/*
 * Métricas de partido NBA — funciones puras, sin DOM ni red.
 * Se cargan en el navegador como `window.NBAMetrics` y en Node con require().
 */
(function (root) {
  'use strict';

  const REG_PERIODS = 4;
  const REG_SEC = 12 * 60;
  const OT_SEC = 5 * 60;
  const REG_GAME_SEC = REG_PERIODS * REG_SEC;

  // Parámetros del modelo. Los valores por defecto son estimaciones; si existe
  // js/calibration.js (generado por tools/calibrate.js con partidos reales),
  // sus valores medidos los reemplazan.
  const CONFIG = {
    leagueAvgTotal: 229,     // total combinado medio por partido (fallback si no hay línea O/U)
    priorWeightMin: 12,      // minutos de juego a partir de los cuales el ritmo en vivo pesa 50 %
    sigma: { a: 18, b: 0 },  // error típico del total: √(a²·rem/48 + b²)
    interval: { q68: 1, q90: 1.645, over: 1 }, // multiplicadores de σ (rango 68 %, 90 %, P(Over))
    endgame: null,           // puntos extra al final (faltas, prórroga) por minuto y diferencia
    calibrated: null,        // { games, generated } si hay calibración cargada
    recentWindowMin: 6,      // ventana del "ritmo reciente"
    // Porcentajes medios para puntos esperados, medidos con 421 box scores de
    // 2026-27 (20-oct a 22-dic). Los anteriores (0.54/0.36/0.78) sesgaban xPts −0.6 pts por equipo.
    league: { fg2: 0.539, fg3: 0.356, ft: 0.779 }
  };

  let CAL = root && root.NBACalibration;
  if (!CAL && typeof require === 'function') {
    try { CAL = require('./calibration.js'); } catch (e) { CAL = null; }
  }
  if (CAL) {
    CONFIG.leagueAvgTotal = CAL.leagueAvgTotal;
    CONFIG.priorWeightMin = CAL.priorWeightMin;
    CONFIG.sigma = CAL.sigma;
    if (CAL.interval) CONFIG.interval = CAL.interval;
    CONFIG.endgame = CAL.endgame;
    // Rangos medidos por minuto y diferencia, distribución de rachas y σ del
    // z-score (dic-2026). Si faltan, se usan las fórmulas anteriores.
    if (CAL.rangeTable) CONFIG.rangeTable = CAL.rangeTable;
    if (CAL.runTail) CONFIG.runTail = CAL.runTail;
    if (CAL.paceSigma) CONFIG.paceSigma = CAL.paceSigma;
    CONFIG.calibrated = { games: CAL.games, generated: CAL.generated };
    if (CAL.seasonRange) CONFIG.calibratedSeason = CAL.seasonRange[0].slice(0, 4) + '-' + CAL.seasonRange[1].slice(2, 4);
  }

  // ── Reloj y tiempo de juego ─────────────────────────────────────────────

  function periodLengthSec(period) {
    return period <= REG_PERIODS ? REG_SEC : OT_SEC;
  }

  function secondsBeforePeriod(period) {
    if (period <= 1) return 0;
    if (period <= REG_PERIODS + 1) return (period - 1) * REG_SEC;
    return REG_GAME_SEC + (period - 1 - REG_PERIODS) * OT_SEC;
  }

  // Acepta "11:32", "0:45", "45.2", "0.0". Devuelve segundos restantes o null.
  function parseClock(display) {
    if (display === null || display === undefined) return null;
    const s = String(display).trim();
    let m = s.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    m = s.match(/^\d+(?:\.\d+)?$/);
    if (m) return Number(s);
    return null;
  }

  // Segundos restantes del periodo actual. ESPN envía `status.clock` numérico;
  // si falta, se interpreta el texto `displayClock`.
  function clockRemainingSec(status) {
    if (typeof status.clock === 'number' && Number.isFinite(status.clock)) return status.clock;
    return parseClock(status.displayClock);
  }

  /*
   * ESPN a veces deja `status.clock` atascado en 0 con el partido EN JUEGO
   * (visto al empezar el Q2 de DEN–OKC el 22-oct-2026: el marcador avanzaba
   * con el reloj en 0.0 durante varios minutos). En juego, un 0 solo es
   * fiable un instante, así que se contrasta con la última jugada:
   *  - misma parte: se usa el reloj de esa jugada;
   *  - jugada de un periodo anterior: el periodo acaba de empezar;
   *  - sin jugadas: se asume el inicio del periodo.
   */
  function reconcileClock(status, plays) {
    const name = status.type && status.type.name;
    if (!(status.type && status.type.state === 'in') || name === 'STATUS_HALFTIME' || name === 'STATUS_END_PERIOD') return null;
    const rem = clockRemainingSec(status);
    if (rem === null || rem > 0) return null;
    const len = periodLengthSec(status.period);
    let last = null;
    for (let i = (plays || []).length - 1; i >= 0; i--) {
      const p = plays[i];
      if (p.period && p.period.number && parseClock(p.clock && p.clock.displayValue) !== null) { last = p; break; }
    }
    if (last && last.period.number === status.period) return parseClock(last.clock.displayValue);
    return len;
  }

  // Tiempo de juego exacto de un partido a partir de `event.status`.
  // `plays` (opcional, del summary) corrige el reloj cuando ESPN lo deja atascado.
  function gameClock(status, plays) {
    const state = status.type ? status.type.state : 'pre';
    const name = status.type ? status.type.name : '';
    const period = status.period || 0;

    if (state === 'pre' || period === 0) {
      return { state, name, period: 0, elapsedSec: 0, remainingSec: REG_GAME_SEC, scheduledSec: REG_GAME_SEC, periodElapsedSec: 0 };
    }

    const scheduledSec = secondsBeforePeriod(Math.max(period, REG_PERIODS) + 1);
    const len = periodLengthSec(period);

    if (state === 'post') {
      return { state, name, period, elapsedSec: scheduledSec, remainingSec: 0, scheduledSec, periodElapsedSec: len };
    }

    const fixed = reconcileClock(status, plays);
    let rem = fixed !== null ? fixed : clockRemainingSec(status);
    if (rem === null) rem = len;
    rem = Math.min(Math.max(rem, 0), len);
    const periodElapsedSec = len - rem;
    const elapsedSec = secondsBeforePeriod(period) + periodElapsedSec;
    return {
      state, name, period, elapsedSec, periodElapsedSec,
      inBreak: name === 'STATUS_HALFTIME' || name === 'STATUS_END_PERIOD',
      clockCorrected: fixed !== null,
      remainingSec: Math.max(0, scheduledSec - elapsedSec),
      scheduledSec
    };
  }

  function periodLabel(i) {
    // i en base 0
    if (i < REG_PERIODS) return 'Q' + (i + 1);
    const ot = i - REG_PERIODS + 1;
    return ot === 1 ? 'OT' : 'OT' + ot;
  }

  // ── Box score de equipo ─────────────────────────────────────────────────

  // Convierte boxscore.teams[i].statistics de ESPN en un objeto numérico.
  function parseTeamBox(statistics) {
    const raw = {};
    (statistics || []).forEach(s => {
      const names = s.name.split('-');
      const vals = String(s.displayValue).split('-');
      if (names.length > 1 && names.length === vals.length) {
        names.forEach((n, k) => { raw[n] = Number(vals[k]); });
      } else {
        raw[s.name] = Number(s.displayValue);
      }
    });
    const num = k => (Number.isFinite(raw[k]) ? raw[k] : 0);
    if (!('fieldGoalsAttempted' in raw)) return null;
    return {
      fgm: num('fieldGoalsMade'),
      fga: num('fieldGoalsAttempted'),
      fg3m: num('threePointFieldGoalsMade'),
      fg3a: num('threePointFieldGoalsAttempted'),
      ftm: num('freeThrowsMade'),
      fta: num('freeThrowsAttempted'),
      oreb: num('offensiveRebounds'),
      dreb: num('defensiveRebounds'),
      // totalTurnovers incluye las pérdidas "de equipo" (p. ej. violación de 24 s)
      tov: 'totalTurnovers' in raw ? num('totalTurnovers') : num('turnovers')
    };
  }

  // Posesiones de un equipo (fórmula de Basketball-Reference, que reparte
  // los rebotes ofensivos según el rebote defensivo del rival).
  function teamPossessions(t, opp) {
    const rebChances = t.oreb + opp.dreb;
    const orebPct = rebChances > 0 ? t.oreb / rebChances : 0;
    return t.fga + 0.4 * t.fta - 1.07 * orebPct * (t.fga - t.fgm) + t.tov;
  }

  function gamePossessions(away, home) {
    return 0.5 * (teamPossessions(away, home) + teamPossessions(home, away));
  }

  // True shooting %: eficiencia de tiro que pondera triples y tiros libres.
  function trueShooting(pts, t) {
    const den = 2 * (t.fga + 0.44 * t.fta);
    return den > 0 ? pts / den : null;
  }

  // Puntos que "deberían" haber salido de esos tiros con porcentajes medios
  // de liga. Si los reales están muy por encima, el ritmo de anotación
  // depende de un acierto que suele bajar (y viceversa).
  function expectedPoints(t, league) {
    const L = league || CONFIG.league;
    const fg2a = t.fga - t.fg3a;
    return fg2a * L.fg2 * 2 + t.fg3a * L.fg3 * 3 + t.fta * L.ft;
  }

  // ── Ritmo y proyección ──────────────────────────────────────────────────

  function perMinute(points, seconds) {
    return seconds > 0 ? points / (seconds / 60) : null;
  }

  // Puntos extra esperados en el tramo final (faltas intencionales, tiros
  // libres, posibilidad de prórroga), según minutos restantes y |diferencia|.
  // Tabla medida en la calibración; se interpola entre minutos.
  function endgameAdjust(endgame, remainingMin, margin) {
    if (!endgame || !endgame.byMinute) return 0;
    const t = 48 - remainingMin;
    const mins = Object.keys(endgame.byMinute).map(Number).sort((a, b) => a - b);
    if (!mins.length || t < mins[0]) return 0;
    const m = Math.abs(margin || 0);
    const idx = endgame.marginBuckets.findIndex(([lo, hi]) => m >= lo && m <= hi);
    const cell = tt => endgame.byMinute[tt][idx < 0 ? endgame.marginBuckets.length - 1 : idx];
    if (t >= mins[mins.length - 1]) return cell(mins[mins.length - 1]);
    for (let i = 0; i < mins.length - 1; i++) {
      if (t <= mins[i + 1]) {
        const f = (t - mins[i]) / (mins[i + 1] - mins[i]);
        return cell(mins[i]) * (1 - f) + cell(mins[i + 1]) * f;
      }
    }
    return 0;
  }

  function sigmaFor(sigma, remainingMin) {
    return Math.sqrt(sigma.a * sigma.a * remainingMin / (REG_GAME_SEC / 60) + sigma.b * sigma.b);
  }

  /*
   * Semianchos de los rangos 68 % y 90 % medidos con errores reales, por
   * minuto de juego (0–47) y |diferencia| en el marcador. Sustituye a
   * σ = √(a²·rem/48 + b²) con multiplicadores fijos, que daba rangos
   * estrechos al principio (64–66 % de cobertura en Q1–Q2) y anchos al final
   * (75–78 % en los últimos 6 min). Generada por tools/calibrate.js.
   * En prórroga se usa el minuto equivalente (48 − minutos restantes).
   *   table: { buckets: [[lo, hi], …], s68: [[por bucket] × 48], s90: …, over }
   * Devuelve { s68, s90, sOver } (sOver: σ de la normal para P(Over)).
   */
  function rangeAt(table, remainingMin, margin) {
    const t = Math.min(47, Math.max(0, 48 - remainingMin));
    const m = Math.abs(margin || 0);
    let b = table.buckets.findIndex(([lo, hi]) => m >= lo && m <= hi);
    if (b < 0) b = table.buckets.length - 1;
    const i = Math.floor(t), f = t - i, j = Math.min(47, i + 1);
    const at = arr => arr[i][b] * (1 - f) + arr[j][b] * f;
    const s68 = at(table.s68), s90 = at(table.s90);
    return { s68, s90, sOver: s68 * (table.over || 1) };
  }

  // Función de distribución normal estándar (Abramowitz-Stegun 7.1.26).
  function normCdf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
    return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
  }

  /*
   * Z-score del ritmo en vivo respecto al prior (línea O/U).
   *
   * Hipótesis nula: los puntos anotados en `elapsedMin` minutos provienen
   * de un proceso con tasa = priorTotal/48 pts/min.
   * Distribución del error: N(0, σ²·elapsed/48) según la calibración.
   *
   * Devuelve:
   *   z         — desviaciones estándar del ritmo observado vs. esperado
   *               (positivo = partido rápido, negativo = partido lento)
   *   pValue    — probabilidad bilateral de observar un z tan extremo por azar
   *   significant — true si |z| ≥ 2 (evidencia estadística contra H₀)
   *   w         — peso adaptativo para el ritmo en vivo:
   *               0 si |z| < 2; crece suavemente a partir de ahí (máx 0.40).
   *               Permite a projectTotal incorporar la señal solo cuando
   *               la evidencia es suficiente.
   *   sigma_obs — desviación típica del total observado en ese tramo
   *
   * opts: { elapsedSec, points, line?, config? }
   */
  function paceZScore(opts) {
    const cfg = Object.assign({}, CONFIG, opts.config || {});
    const elapsedMin = opts.elapsedSec / 60;
    if (!(elapsedMin > 0)) return null;

    const priorTotal = Number.isFinite(opts.line) && opts.line > 0 ? opts.line : cfg.leagueAvgTotal;
    const priorRate  = priorTotal / (REG_GAME_SEC / 60);
    const expected   = priorRate * elapsedMin;

    // Error típico de los puntos anotados en ese tramo frente a lo esperado.
    // Medido (paceSigma): var = c²·x + d²·x², x = minutos/48; el término x²
    // recoge lo que la línea se equivoca en todo el partido. Antes se usaba
    // σ = a·√x, que daba z con desviación típica 0.87–0.95 en vez de 1.
    const x = elapsedMin / (REG_GAME_SEC / 60);
    const ps = cfg.paceSigma;
    const sigmaObs = ps ? Math.sqrt(ps.c * ps.c * x + ps.d * ps.d * x * x) : cfg.sigma.a * Math.sqrt(x);
    if (!(sigmaObs > 0)) return null;

    const z = (opts.points - expected) / sigmaObs;

    // p-valor bilateral (dos colas)
    const pValue = 2 * (1 - normCdf(Math.abs(z)));

    // Peso adaptativo: 0 si |z| < 2; sube linealmente hasta 0.40 en |z| = 4+
    const absZ = Math.abs(z);
    const w = absZ < 2 ? 0 : Math.min(0.40, (absZ - 2) * 0.20);

    return { z, pValue, significant: absZ >= 2, w, sigmaObs, priorTotal, expected, points: opts.points };
  }

  // ── CDF de Poisson ─────────────────────────────────────────────────────
  // P(X ≤ k) donde X ~ Poisson(lambda). Suma exacta; válida para k ≤ ~200.
  function poissonCdf(k, lambda) {
    if (!(lambda > 0)) return k >= 0 ? 1 : 0;
    let cdf = 0, term = Math.exp(-lambda);
    for (let i = 0; i <= Math.max(0, k); i++) {
      cdf += term;
      term *= lambda / (i + 1);
    }
    return Math.min(1, cdf);
  }

  /*
   * Detecta la racha activa de puntos consecutivos sin respuesta
   * y evalúa su significación estadística con un modelo de Poisson.
   *
   * Recorre la jugada a jugada hacia atrás desde nowElapsedSec buscando
   * la última vez que el equipo contrario anotó: lo que haya marcado
   * el equipo activo desde ese momento es la racha.
   *
   * priorRate (pts/min combinados): λ_equipo = priorRate / 2.
   * p-valor = P(X ≥ runPts | Poisson(λ·duraciónMin)) — unilateral.
   *
   * Devuelve:
   *   awayRun / homeRun   — puntos de la racha de cada equipo (el que no está
   *                         en racha tiene 0)
   *   leader              — 'away' | 'home' | null (si ambos anotaron al mismo tiempo)
   *   durationSec         — duración de la racha en segundos
   *   pValue              — probabilidad Poisson de una racha tan extrema por azar
   *   significant         — true si pValue < 0.05
   *
   * opts: { plays, elapsedSec, priorRate? (pts/min combinados), line?, config? }
   */
  function scoreRunStats(opts) {
    const plays = opts.plays || [];
    const now = opts.elapsedSec;
    const cfg = Object.assign({}, CONFIG, opts.config || {});
    const priorTotal = Number.isFinite(opts.line) && opts.line > 0 ? opts.line : cfg.leagueAvgTotal;
    const priorRate = Number.isFinite(opts.priorRate) && opts.priorRate > 0
      ? opts.priorRate : priorTotal / (REG_GAME_SEC / 60);

    // Construye secuencia de eventos de marcador sin duplicados, hasta 'now'
    const events = [];
    for (const p of plays) {
      const t = playElapsedSec(p);
      if (t === null || t > now + 2) continue;
      if (!Number.isFinite(p.awayScore) || !Number.isFinite(p.homeScore)) continue;
      const last = events[events.length - 1];
      if (!last || p.awayScore !== last[1] || p.homeScore !== last[2]) {
        events.push([t, p.awayScore, p.homeScore]);
      }
    }
    if (events.length < 2) return null;

    const run = currentRun(events);
    const { awayRun, homeRun, leader, durationSec } = run;
    const runPts = Math.max(awayRun, homeRun);
    const durationMin = durationSec / 60;

    // λ = ritmo esperado de un equipo en ese tramo (mitad del combinado)
    const lambda = (priorRate / 2) * durationMin;
    /*
     * p-valor. Con calibración (runTail): fracción de los momentos de partidos
     * reales en que la racha en curso era de al menos runPts puntos. El de
     * Poisson trataba cada punto como un suceso independiente (llegan de 2 en
     * 2 y de 3 en 3) y se aplicaba a la racha ya elegida por ser la actual:
     * marcaba "significativa" el 25 % de los minutos en lugar del 5 %.
     */
    const tail = cfg.runTail;
    const pValue = runPts <= 0 ? 1
      : tail ? tail[Math.min(runPts, tail.length - 1)]
      : 1 - poissonCdf(runPts - 1, lambda);

    return { awayRun, homeRun, leader, durationSec, pValue, significant: pValue < 0.05, lambda, method: tail ? 'empirical' : 'poisson' };
  }

  /*
   * Racha en curso a partir de la secuencia de marcadores [[t, visitante, local], …]
   * (solo los cambios). Recorre hacia atrás hasta que anota el otro equipo.
   */
  function currentRun(events) {
    let awayRun = 0, homeRun = 0, runStartT = events[events.length - 1][0];
    for (let i = events.length - 1; i > 0; i--) {
      const dA = events[i][1] - events[i - 1][1];
      const dH = events[i][2] - events[i - 1][2];
      if (dA < 0 || dH < 0) break; // marcador regresivo (no debería pasar)
      // Ambos anotaron en el mismo paso → fin de la racha
      if (dA > 0 && dH > 0) { runStartT = events[i][0]; break; }
      // El equipo contrario al que lleva la racha anotó → fin de la racha
      if (dA > 0 && homeRun > 0) { runStartT = events[i][0]; break; }
      if (dH > 0 && awayRun > 0) { runStartT = events[i][0]; break; }
      awayRun += dA;
      homeRun += dH;
      runStartT = events[i - 1][0];
    }
    const leader = awayRun > 0 && homeRun === 0 ? 'away'
      : homeRun > 0 && awayRun === 0 ? 'home' : null;
    const durationSec = Math.max(1, events[events.length - 1][0] - runStartT);
    return { awayRun, homeRun, leader, durationSec };
  }

  /*
   * Actualización bayesiana de la tasa de anotación (modelo conjugado gaussiano).
   *
   * Modelo:
   *   Prior   r ~ N(μ₀, σ₀²)   donde μ₀ = línea/48, σ₀ = a/48
   *   Verosimilitud   r̂ = pts/elapsed ~ N(r, σ_obs²)   σ_obs = a/√(48·elapsed)
   *   Posterior r | datos ~ N(μ_post, σ_post²)
   *
   * El peso del prior en la media posterior es:
   *   w_prior = σ_obs² / (σ₀² + σ_obs²)
   * que converge a 0 (prior irrelevante) cuando elapsed → ∞ y a 1 cuando
   * elapsed → 0 (sin datos, el posterior = prior).
   *
   * Devuelve:
   *   muPost     — media posterior de la tasa (pts/min)
   *   sigmaPost  — desviación típica posterior de la tasa
   *   mu0        — media prior (línea/48)
   *   liveRate   — tasa observada en vivo (pts/elapsed)
   *   priorWeight — peso del prior en μ_post (1 = todo prior, 0 = todo datos)
   *   projTotal  — pts + muPost·remMin (sin ajuste de final)
   *
   * opts: { elapsedSec, remainingSec, points, line?, config? }
   */
  function bayesPosteriorRate(opts) {
    const cfg = Object.assign({}, CONFIG, opts.config || {});
    const elapsedMin = opts.elapsedSec / 60;
    if (!(elapsedMin > 0)) return null;

    const priorTotal = Number.isFinite(opts.line) && opts.line > 0 ? opts.line : cfg.leagueAvgTotal;
    const mu0 = priorTotal / (REG_GAME_SEC / 60);
    // Incertidumbre del prior sobre la tasa real: varianza cross-partido ≈ (a/48)²
    const sigma0 = cfg.sigma.a / (REG_GAME_SEC / 60);
    const sigma0sq = sigma0 * sigma0;

    const liveRate = opts.points / elapsedMin;
    // Incertidumbre de la estimación de tasa a partir de lo observado
    const sigmaObs = cfg.sigma.a * Math.sqrt(elapsedMin / (REG_GAME_SEC / 60)) / elapsedMin;
    const sigmaObssq = sigmaObs * sigmaObs;

    const sigmaPostsq = 1 / (1 / sigma0sq + 1 / sigmaObssq);
    const muPost = sigmaPostsq * (mu0 / sigma0sq + liveRate / sigmaObssq);
    const priorWeight = sigmaPostsq / sigma0sq; // → 1 sin datos, → 0 con muchos datos

    const remainingMin = (opts.remainingSec || 0) / 60;
    const projTotal = opts.points + muPost * remainingMin;

    return {
      muPost, sigmaPost: Math.sqrt(sigmaPostsq), mu0, liveRate,
      priorWeight, projTotal, priorTotal
    };
  }

  /*
   * Desviación típica condicional al estado del partido.
   *
   * El modelo base σ = √(a²·rem/48 + b²) asume varianza constante por unidad
   * de tiempo. En partidos muy cerrados en los últimos minutos, la varianza real
   * es mayor: las faltas intencionales inflan los puntos y la probabilidad de
   * prórroga añade incertidumbre extra que el ajuste `endgame` no captura en σ.
   *
   * Factor de amplificación f > 1 cuando margen < 5 pts y rem < 10 min;
   * máximo en margen = 0, rem = 0 (f = 1.30); fuera de ese umbral, f = 1.
   *
   * conditionalSigma = sigmaBase × f(margen, rem)
   */
  function conditionalSigma(sigmaBase, remainingMin, margin) {
    const m = Math.abs(margin || 0);
    if (remainingMin > 10 || m > 5) return sigmaBase;
    const f = 1 + 0.30 * (1 - m / 5) * (1 - remainingMin / 10);
    return sigmaBase * f;
  }

  /*
   * Proyección del total combinado (incluye la prórroga esperada).
   *  - lineal: los minutos que faltan se anotan al ritmo actual.
   *  - ajustada: el ritmo de lo que falta mezcla el ritmo en vivo con el
   *    esperado antes del partido (línea O/U o media de liga). El peso del
   *    ritmo en vivo es w = t / (t + K); con K = null pesa 0, que es lo que
   *    resultó óptimo al calibrar con la temporada 2025-26.
   *    En el tramo final se suma el ajuste por faltas/prórroga.
   *  - rangos 68 % y 90 %, calibrados con los errores reales.
   *  - pOver: probabilidad de que el total final supere la línea.
   */
  function projectTotal(opts) {
    const cfg = Object.assign({}, CONFIG, opts.config || {});
    const pts = opts.points;
    const elapsedMin = opts.elapsedSec / 60;
    const remainingMin = opts.remainingSec / 60;
    const priorTotal = Number.isFinite(opts.line) && opts.line > 0 ? opts.line : cfg.leagueAvgTotal;
    const priorRate = priorTotal / (REG_GAME_SEC / 60);
    const liveRate = elapsedMin > 0 ? pts / elapsedMin : null;

    // Tasa de anotación combinada: tres modos excluyentes (en orden de prioridad):
    //   1. bayesian: true  → usa muPost del modelo gaussiano conjugado
    //   2. adaptivePace    → usa peso z-score solo cuando |z| ≥ 2
    //   3. default         → w = 0 (calibrado óptimo en promedio)
    let w, pace = null, bayes = null;
    if (opts.bayesian && elapsedMin > 0) {
      bayes = bayesPosteriorRate({
        elapsedSec: opts.elapsedSec, remainingSec: opts.remainingSec,
        points: pts, line: opts.line, config: opts.config
      });
      // También calculamos el z-score para mostrarlo en la UI
      pace = paceZScore({ elapsedSec: opts.elapsedSec, points: pts, line: opts.line, config: opts.config });
      w = bayes ? (1 - bayes.priorWeight) : 0; // peso de los datos en vivo (complementario al prior)
    } else if (opts.adaptivePace && liveRate !== null) {
      pace = paceZScore({ elapsedSec: opts.elapsedSec, points: pts, line: opts.line, config: opts.config });
      w = pace ? pace.w : 0;
    } else {
      w = cfg.priorWeightMin === null ? 0 : elapsedMin / (elapsedMin + cfg.priorWeightMin);
    }
    // Con bayesian usamos muPost directamente; sin él, mezcla lineal estándar
    const blendedRate = bayes
      ? bayes.muPost
      : liveRate === null ? priorRate : w * liveRate + (1 - w) * priorRate;

    // Sin tiempo restante no hay faltas ni tiros libres por llegar
    const endgame = remainingMin > 0 ? endgameAdjust(cfg.endgame, remainingMin, opts.margin) : 0;
    const sigmaBase = sigmaFor(cfg.sigma, remainingMin);
    const sigma = opts.conditionalSigma
      ? conditionalSigma(sigmaBase, remainingMin, opts.margin)
      : sigmaBase;
    const adjusted = pts + blendedRate * remainingMin + endgame;
    const iv = cfg.interval;
    const hasLine = Number.isFinite(opts.line) && opts.line > 0;
    // Semianchos de los rangos y σ para P(Over): tabla medida si existe y no
    // se pidió σ condicional; si no, la fórmula paramétrica anterior.
    const tbl = cfg.rangeTable && !opts.conditionalSigma && remainingMin > 0
      ? rangeAt(cfg.rangeTable, remainingMin, opts.margin) : null;
    const h68 = remainingMin <= 0 ? 0 : tbl ? tbl.s68 : iv.q68 * sigma;
    const h90 = remainingMin <= 0 ? 0 : tbl ? tbl.s90 : iv.q90 * sigma;
    const sigmaOver = tbl ? tbl.sOver : iv.over * sigma;

    return {
      linear: liveRate === null ? null : pts + liveRate * remainingMin,
      adjusted,
      low: adjusted - h68,
      high: adjusted + h68,
      low90: adjusted - h90,
      high90: adjusted + h90,
      pOver: !hasLine ? null
        : sigmaOver > 0 ? 1 - normCdf((opts.line - adjusted) / sigmaOver)
        : (adjusted > opts.line ? 1 : 0),
      sigma,
      sigmaOver,
      endgame,
      liveWeight: w,
      pace,
      bayes,
      priorTotal,
      priorSource: Number.isFinite(opts.line) && opts.line > 0 ? 'line' : 'league'
    };
  }

  // P(total final > línea) para cualquier línea, con la proyección ya calculada.
  function probOver(projection, line, config) {
    const iv = Object.assign({}, CONFIG, config || {}).interval;
    if (!projection || !Number.isFinite(line)) return null;
    const s = Number.isFinite(projection.sigmaOver) ? projection.sigmaOver : iv.over * projection.sigma;
    if (!(s > 0)) return projection.adjusted > line ? 1 : 0;
    return 1 - normCdf((line - projection.adjusted) / s);
  }

  // Separa la línea previa y la línea en vivo de la respuesta de la API
  // "core" de ESPN (…/competitions/{id}/odds). Los proveedores "Live Odds"
  // publican la línea en vivo; el resto, la de antes del partido.
  function parseCoreOdds(data) {
    const items = (data && data.items) || [];
    const pick = live => {
      const it = items.find(o => Number.isFinite(o.overUnder) && /live/i.test(o.provider && o.provider.name || '') === live);
      return it ? { line: it.overUnder, provider: it.provider.name.replace(/\s*-\s*Live Odds/i, '') } : null;
    };
    return { pre: pick(false), live: pick(true) };
  }

  // ── Mercados de cuarto ────────────────────────────────────────────────

  // Cuarto al que se refieren los mercados ahora mismo. En una pausa
  // (fin de cuarto o descanso) es el cuarto siguiente, con 12:00 por jugar.
  // Las prórrogas no tienen distribución propia: devuelve null.
  function quarterState(clock, awayLs, homeLs) {
    if (!clock || clock.state !== 'in') return null;
    if (clock.inBreak) {
      const q = clock.period + 1;
      return q <= REG_PERIODS ? { quarter: q, group: q === 4 ? 'q4' : 'q13', remSec: REG_SEC, aPts: 0, hPts: 0 } : null;
    }
    const q = clock.period;
    if (q > REG_PERIODS) return null;
    return {
      quarter: q, group: q === 4 ? 'q4' : 'q13',
      remSec: Math.max(0, REG_SEC - clock.periodElapsedSec),
      aPts: awayLs[q - 1] || 0, hPts: homeLs[q - 1] || 0
    };
  }

  // Tramos de tiempo restante que rodean st.remSec y el peso para interpolar.
  function remainingBuckets(dist, st) {
    const step = dist.step;
    const s = Math.min(REG_SEC, Math.max(step, st.remSec));
    const lo = Math.max(step, Math.floor(s / step) * step);
    const hi = Math.min(REG_SEC, lo + step);
    const g = dist.groups[st.group].byRem;
    return [{ r: g[lo], w: hi === lo ? 1 : (hi - s) / (hi - lo) }, { r: g[hi], w: hi === lo ? 0 : (s - lo) / (hi - lo) }];
  }

  /*
   * Contexto del partido para los mercados de cuarto: cuánto se aparta lo
   * esperado en el tiempo restante de la media de liga.
   *   shiftTotal: puntos extra esperados (línea O/U por encima de la media)
   *   shiftDiff:  ventaja esperada del local (spread de ESPN: negativo = local favorito)
   */
  function quarterShifts(remSec, line, spread, leagueAvgTotal) {
    const f = remSec / REG_GAME_SEC;
    return {
      shiftTotal: Number.isFinite(line) && line > 0 ? (line - (leagueAvgTotal || CONFIG.leagueAvgTotal)) * f : 0,
      shiftDiff: Number.isFinite(spread) ? -spread * f : 0
    };
  }

  /*
   * Probabilidades de un mercado de cuarto. `market.type`:
   *   'total'  → total del cuarto  (over = más de la línea)
   *   'home' / 'away' → total del equipo en el cuarto
   *   'spread' → hándicap del local (over = el local cubre: local + línea > visitante)
   * `st.shiftTotal` / `st.shiftDiff` (opcionales) desplazan la distribución
   * de liga según el contexto del partido (ver quarterShifts).
   * Devuelve { pOver, pUnder, pPush }.
   */
  function quarterMarket(dist, st, market) {
    const line = market.line;
    if (!dist || !st || !Number.isFinite(line)) return null;
    const t = market.type;
    const current = t === 'total' ? st.aPts + st.hPts : t === 'home' ? st.hPts : t === 'away' ? st.aPts : st.hPts - st.aPts;
    // spread: el local cubre si (diferencia final + línea) > 0 ⇔ diferencia final > −línea
    const threshold = t === 'spread' ? -line : line;
    const sT = st.shiftTotal || 0, sD = st.shiftDiff || 0;
    const shift = st.remSec <= 0 ? 0
      : t === 'total' ? sT : t === 'home' ? (sT + sD) / 2 : t === 'away' ? (sT - sD) / 2 : sD;

    // Desplazamiento entero exacto; uno fraccionario se interpola entre los dos enteros vecinos
    const fromHist = (hist, off, k) => {
      let n = 0, over = 0, push = 0;
      hist.forEach((c, i) => {
        const v = current + i + off + k;
        n += c;
        if (v > threshold) over += c;
        else if (v === threshold) push += c;
      });
      return { over: over / n, push: push / n };
    };
    const k0 = Math.floor(shift), fk = shift - k0;
    const shifted = (hist, off) => {
      const a = fromHist(hist, off, k0);
      if (!fk) return a;
      const b = fromHist(hist, off, k0 + 1);
      return { over: (1 - fk) * a.over + fk * b.over, push: (1 - fk) * a.push + fk * b.push };
    };

    let over = 0, push = 0;
    if (st.remSec <= 0) {
      const r = fromHist([1], 0, 0); // cuarto terminado: no se anota más
      over = r.over; push = r.push;
    } else {
      for (const { r, w } of remainingBuckets(dist, st)) {
        if (!w) continue;
        const p = t === 'total' ? shifted(r.t, 0) : (t === 'home' || t === 'away') ? shifted(r.m, 0) : shifted(r.d.c, r.d.off);
        over += w * p.over; push += w * p.push;
      }
    }
    return { pOver: over, pUnder: 1 - over - push, pPush: push };
  }

  // ── Proyección por cuarto y por mitad ─────────────────────────────────
  // Distribuciones discretas { off, p[] }: P(valor = off + i) = p[i].

  function normDist(hist, off) {
    const n = hist.reduce((a, b) => a + b, 0) || 1;
    return { off: off || 0, p: hist.map(c => c / n) };
  }
  function mixDist(a, b, w) {          // (1−w)·a + w·b
    if (!w) return a;
    const off = Math.min(a.off, b.off);
    const len = Math.max(a.off + a.p.length, b.off + b.p.length) - off;
    const p = new Array(len).fill(0);
    a.p.forEach((v, i) => { p[a.off - off + i] += (1 - w) * v; });
    b.p.forEach((v, i) => { p[b.off - off + i] += w * v; });
    return { off, p };
  }
  function shiftDist(d, s) {           // desplazamiento fraccionario interpolado
    const k = Math.floor(s), f = s - k;
    const a = { off: d.off + k, p: d.p };
    return f ? mixDist(a, { off: d.off + k + 1, p: d.p }, f) : a;
  }
  function convolve(a, b) {
    const p = new Array(a.p.length + b.p.length - 1).fill(0);
    a.p.forEach((x, i) => { if (x) b.p.forEach((y, j) => { p[i + j] += x * y; }); });
    return { off: a.off + b.off, p };
  }
  function distMean(d) { return d.p.reduce((s, v, i) => s + v * (d.off + i), 0); }
  function distQuantile(d, q) {
    let acc = 0;
    for (let i = 0; i < d.p.length; i++) { acc += d.p[i]; if (acc >= q - 1e-12) return d.off + i; }
    return d.off + d.p.length - 1;
  }
  const pointDist = v => ({ off: v, p: [1] });

  // Puntos que faltan en un tramo de cuarto: 't' total, 'm' un equipo, 'd' diferencia.
  function segmentDist(qd, group, remSec, kind, shift) {
    if (remSec <= 0) return pointDist(0);
    const parts = remainingBuckets(qd, { group, remSec });
    const pick = r => (kind === 'd' ? normDist(r.d.c, r.d.off) : normDist(r[kind], 0));
    let d = pick(parts[0].r);
    if (parts[1].w) d = mixDist(d, pick(parts[1].r), parts[1].w);
    return shift ? shiftDist(d, shift) : d;
  }

  /*
   * Proyección de cada cuarto (Q1–Q4) y de cada mitad (H1, H2): total y por equipo.
   *  - cuarto terminado: resultado real;
   *  - cuarto en curso: lo anotado + lo que falta (distribución empírica del tramo);
   *  - cuarto por jugar: distribución de un cuarto completo.
   * Todo ajustado por la línea O/U y el spread del partido. Las mitades suman
   * sus cuartos (convolución, cuartos independientes). Rango: percentiles 10–90.
   */
  function periodProjections(qd, opts) {
    if (!qd) return null;
    const { clock, awayLs, homeLs, line, spread } = opts;
    const quarters = [];
    const dists = [];
    for (let q = 1; q <= REG_PERIODS; q++) {
      const group = q === 4 ? 'q4' : 'q13';
      const a0 = awayLs[q - 1] || 0, h0 = homeLs[q - 1] || 0;
      let status, rem;
      if (clock.state === 'post' || (clock.state === 'in' && (q < clock.period || (q === clock.period && clock.inBreak)))) {
        status = 'final'; rem = 0;
      } else if (clock.state === 'in' && q === clock.period) {
        status = 'live'; rem = Math.max(0, REG_SEC - clock.periodElapsedSec);
      } else {
        status = 'future'; rem = REG_SEC;
      }
      const sh = quarterShifts(rem, line, spread, qd.leagueAvgTotal);
      const away = convolve(pointDist(status === 'future' ? 0 : a0), segmentDist(qd, group, rem, 'm', (sh.shiftTotal - sh.shiftDiff) / 2));
      const home = convolve(pointDist(status === 'future' ? 0 : h0), segmentDist(qd, group, rem, 'm', (sh.shiftTotal + sh.shiftDiff) / 2));
      const total = convolve(pointDist(status === 'future' ? 0 : a0 + h0), segmentDist(qd, group, rem, 't', sh.shiftTotal));
      dists.push({ away, home, total });
      quarters.push({ label: 'Q' + q, status, remSec: rem, away: summarize(away, group), home: summarize(home, group), total: summarize(total, group) });
    }
    const half = (i, j, label) => {
      const s = quarters[i].status === 'final' && quarters[j].status === 'final' ? 'final'
        : quarters[i].status === 'future' && quarters[j].status === 'future' ? 'future' : 'live';
      return {
        label, status: s,
        away: summarize(convolve(dists[i].away, dists[j].away)),
        home: summarize(convolve(dists[i].home, dists[j].home)),
        total: summarize(convolve(dists[i].total, dists[j].total))
      };
    };
    return { quarters, halves: [half(0, 1, 'H1'), half(2, 3, 'H2')] };
  }
  // Percentiles del rango "80 %" medidos en la validación (tools/build-quarter-dist.js):
  // con puntos enteros, 10–90 queda ancho en Q1–Q3 (≈84 %) y 12–88 da ≈81 %; en las
  // mitades (cuartos correlacionados) 10–90 da ≈81–83 %. Q4: 10–90 cubría el 83.2 %
  // (2025-26) y el 84.9 % (2026-27); 12–88 da 78.3 % y 82.0 % (dic-2026).
  const RANGE_Q = { q13: [0.12, 0.88], q4: [0.12, 0.88], half: [0.10, 0.90] };
  function summarize(d, kind) {
    const [lo, hi] = RANGE_Q[kind] || RANGE_Q.half;
    return { mean: distMean(d), lo: distQuantile(d, lo), hi: distQuantile(d, hi), dist: d };
  }

  // Valor esperado por unidad apostada a cuota decimal `odds`.
  function expectedValue(pWin, pPush, odds) {
    return Number.isFinite(odds) && odds > 1 ? pWin * odds + (pPush || 0) - 1 : null;
  }

  // Probabilidades implícitas de un par de cuotas, sin el margen de la casa.
  function fairFromOdds(o1, o2) {
    if (!(o1 > 1 && o2 > 1)) return null;
    const i1 = 1 / o1, i2 = 1 / o2;
    return { p1: i1 / (i1 + i2), p2: i2 / (i1 + i2), margin: i1 + i2 - 1 };
  }

  /*
   * Cada cuánto actualizar la página según el estado de los partidos:
   *  - alguno en juego → 5 s: solo se pide el scoreboard (ligero, ~0.3 s);
   *    la jugada a jugada y la línea en vivo van aparte, en segundo plano;
   *  - alguno empieza en ≤ 10 min, o ya debería haber empezado → 30 s;
   *  - el resto (próximo partido más tarde, todos terminados o ninguno)
   *    → 5 min; así nunca se llega tarde al inicio de un partido.
   * `events` son los del scoreboard de ESPN; `now` en milisegundos.
   */
  const REFRESH = { live: 5000, soon: 30000, idle: 300000 };
  function refreshDelay(events, now) {
    const evs = events || [];
    if (evs.some(e => e.status && e.status.type && e.status.type.state === 'in')) return REFRESH.live;
    const starts = evs
      .filter(e => e.status && e.status.type && e.status.type.state === 'pre')
      .map(e => Date.parse(e.date)).filter(Number.isFinite);
    if (starts.length && Math.min(...starts) - now <= 10 * 60000) return REFRESH.soon;
    return REFRESH.idle;
  }

  /*
   * Probabilidad de victoria y margen final en vivo (del local).
   *   margen final = margen actual + k·(−spread)·(rem/48) + ε,  ε ~ N(0, √(a²·rem/48 + b²))
   * (margen y rango 80 %). Para las probabilidades se usan kWin y σ·pScale,
   * ajustados por log-loss: la σ del margen se infla con las palizas.
   * Parámetros medidos con tools/calibrate-winprob.js (js/winprob-cal.js).
   * spread de ESPN: negativo = local favorito. Sin spread, μ = 0.
   * Devuelve { pHome, pAway, mean, lo, hi (80 %), sigma, pHomeCover }.
   */
  const WP_DEFAULT = { k: 1, a: 13, b: 1.5 };
  function winProbability(opts) {
    let cfg = opts.config;
    if (!cfg) {
      const W = (root && root.NBAWinProbCal) || (typeof require === 'function' ? (() => { try { return require('./winprob-cal.js'); } catch (e) { return null; } })() : null);
      cfg = W || WP_DEFAULT;
    }
    const r = Math.max(0, opts.remainingSec) / REG_GAME_SEC;
    const s = Number.isFinite(opts.spread) ? opts.spread : 0;
    const mean = opts.margin + cfg.k * (-s) * r;
    const sigma = Math.sqrt(cfg.a * cfg.a * r + cfg.b * cfg.b);
    const z80 = 1.2816;
    // Probabilidades con su propio peso del spread y escala de σ (calibrados aparte)
    const kW = Number.isFinite(cfg.kWin) ? cfg.kWin : cfg.k;
    const meanW = opts.margin + kW * (-s) * r;
    const sigmaW = sigma * (cfg.pScale || 1);
    const pHome = 1 - normCdf((0 - meanW) / sigmaW);
    // Margen: semiancho del rango 80 % medido por minuto (marginQ80). Con la
    // fórmula, el rango cubría el 77–80 % a mitad de partido y el 89–96 % en
    // los dos últimos minutos.
    let half80 = z80 * sigma, sigmaM = sigma;
    if (Array.isArray(cfg.marginQ80) && r > 0) {
      const t = Math.min(47, Math.max(0, 48 - r * 48)), i = Math.floor(t), j = Math.min(47, i + 1), f = t - i;
      half80 = cfg.marginQ80[i] * (1 - f) + cfg.marginQ80[j] * f;
      sigmaM = half80 / z80;
    }
    // Con el reloj a 0 se mantiene σ = b de la fórmula: si hay empate viene una
    // prórroga y el margen aún no está decidido.
    // Cubrir el spread usa el modelo del margen (k, σ): con kWin exageraba al favorito
    // (decía 55 % antes del partido cuando los favoritos cubrieron el 49.3 % en 2025-26)
    // coverScale: escala de σ para P(cubrir), ajustada por log-loss (las colas
    // del margen son más largas que una normal; sin ella decía 75–85 % cuando
    // ocurría el 63–74 % en 2026-27).
    const sigmaC = sigmaM * (cfg.coverScale || 1);
    const pHomeCover = !Number.isFinite(opts.spread) ? null
      : sigmaC > 0 ? 1 - normCdf((-s - mean) / sigmaC) : (mean > -s ? 1 : 0);
    return {
      pHome, pAway: 1 - pHome, mean, sigma: sigmaM, lo: mean - half80, hi: mean + half80, pHomeCover,
      sigmaCover: sigmaC, spreadLine: Number.isFinite(opts.spread) ? opts.spread : null
    };
  }

  /*
   * Hándicap del partido completo para cualquier línea (líneas alternativas).
   *   line = hándicap del local (negativo = el local da puntos); el local cubre
   *   si margen final + line > 0.
   * Usa el margen del modelo (mean) con una σ que va de la σ ajustada para el
   * spread previo (coverScale, en la propia línea del spread: coincide con
   * pHomeCover) a la σ medida del margen (marginQ80) a HCP_BLEND puntos o más.
   * Medido con 1,18 M de pares estado-línea (2025-26 y 2026-27): con la σ inflada
   * en todas las líneas el error de calibración era 3.2 % (6 % a >12 pts del
   * spread); con la σ medida, 2.6 % junto al spread; con esta mezcla, 0.7 %
   * global y 0.8–0.9 % junto al spread. Mezclar la σ (no la probabilidad)
   * mantiene P decreciente con la línea.
   * Líneas enteras: devolución si el margen queda justo en −line (los márgenes
   * son enteros: corrección de continuidad de ±0.5).
   */
  const HCP_BLEND = 8;
  function handicapSigma(win, line) {
    const base = win.sigma;
    const scale = base > 0 && Number.isFinite(win.sigmaCover) ? win.sigmaCover / base : 1;
    if (!Number.isFinite(win.spreadLine) || !(scale > 1)) return base;
    const x = Math.max(0, 1 - Math.abs(line - win.spreadLine) / HCP_BLEND);
    return base * (1 + (scale - 1) * x);
  }
  function handicapProb(win, line) {
    const T = -line, mu = win.mean, s = handicapSigma(win, line);
    if (!(s > 0)) {
      const d = mu - T;
      return { line, pHome: d > 0 ? 1 : 0, pAway: d < 0 ? 1 : 0, pPush: d === 0 ? 1 : 0 };
    }
    // En la NBA no hay empates (prórroga): −0.5, 0 y +0.5 son la misma apuesta
    // (ganar el partido). Se reparte a medias la masa que la normal pone en 0.
    if (Math.abs(T) <= 0.5) {
      const pHome = 1 - normCdf(-mu / handicapSigma(win, 0));
      return { line, pHome, pAway: 1 - pHome, pPush: 0 };
    }
    if (Number.isInteger(T)) {
      const pHome = 1 - normCdf((T + 0.5 - mu) / s), pAway = normCdf((T - 0.5 - mu) / s);
      return { line, pHome, pAway, pPush: Math.max(0, 1 - pHome - pAway) };
    }
    const pHome = 1 - normCdf((T - mu) / s);
    return { line, pHome, pAway: 1 - pHome, pPush: 0 };
  }
  // Escalera de líneas .5 alrededor de la más pareja (≈50 %), del local más
  // generoso al más exigente (como la muestran las casas).
  function handicapLadder(win, n) {
    const k = Number.isFinite(n) ? n : 6;
    const c = Math.round(-win.mean - 0.5) + 0.5;
    const out = [];
    for (let i = k; i >= -k; i--) out.push(handicapProb(win, c + i));
    return out;
  }

  /*
   * Liquida una señal registrada en la calculadora de cuarto.
   * `sig`: { quarter, type, line, o1, o2, ev1, ev2 } (lado 1 = Más / local cubre).
   * `game`: { state, period, inBreak, awayLs, homeLs } con los parciales actuales.
   * Devuelve null si el cuarto aún no terminó; si no, el resultado de cada lado,
   * el lado con valor (el de mayor valor esperado, si es positivo) y su beneficio
   * a 1 unidad apostada.
   */
  function settleSignal(sig, game) {
    const q = sig.quarter;
    const done = game.state === 'post' || game.period > q || (game.period === q && game.inBreak);
    if (!done) return null;
    const a = game.awayLs[q - 1] || 0, h = game.homeLs[q - 1] || 0;
    const v = sig.type === 'total' ? a + h : sig.type === 'home' ? h : sig.type === 'away' ? a : h - a + sig.line;
    const ref = sig.type === 'spread' ? 0 : sig.line;
    const r1 = v > ref ? 'win' : v === ref ? 'push' : 'lose';
    const r2 = r1 === 'push' ? 'push' : r1 === 'win' ? 'lose' : 'win';
    const best = Math.max(sig.ev1 ?? -Infinity, sig.ev2 ?? -Infinity);
    const pick = best > 0 ? (sig.ev1 >= sig.ev2 ? 1 : 2) : null;
    const res = pick === 1 ? r1 : pick === 2 ? r2 : null;
    const odds = pick === 1 ? sig.o1 : sig.o2;
    const profit = res === 'win' ? odds - 1 : res === 'lose' ? -1 : res === 'push' ? 0 : null;
    return { actual: sig.type === 'spread' ? h - a : v, r1, r2, pick, result: res, profit };
  }

  /*
   * Parciales por cuarto coherentes con el marcador total. ESPN a veces
   * actualiza el marcador y los parciales en momentos distintos (medido el
   * 23-oct-2026: 2 de 72 muestras, y al empezar un cuarto puede faltar su
   * parcial). El periodo en curso se recalcula como total − periodos cerrados.
   */
  function consistentLinescores(ls, total, period) {
    const out = (ls || []).slice();
    const n = Math.max(out.length, period || 0);
    while (out.length < n) out.push(0);
    if (!n || !Number.isFinite(total)) return out;
    const closed = out.slice(0, n - 1).reduce((a, b) => a + (b || 0), 0);
    if (total - closed >= 0) out[n - 1] = total - closed;
    return out;
  }

  // Segundos de juego transcurridos en el momento de una jugada de ESPN.
  function playElapsedSec(play) {
    const period = play.period && play.period.number;
    const rem = parseClock(play.clock && play.clock.displayValue);
    if (!period || rem === null) return null;
    return secondsBeforePeriod(period) + (periodLengthSec(period) - rem);
  }

  // Ritmo de anotación en los últimos `windowMin` minutos de juego, usando
  // el marcador acumulado de la jugada a jugada.
  function recentRate(plays, nowElapsedSec, currentTotal, windowMin) {
    const win = (windowMin || CONFIG.recentWindowMin) * 60;
    if (!plays || !plays.length || nowElapsedSec < 120) return null;
    const from = Math.max(0, nowElapsedSec - win);
    let totalAtFrom = 0;
    for (const p of plays) {
      const t = playElapsedSec(p);
      if (t === null) continue;
      if (t > from) break;
      if (Number.isFinite(p.awayScore) && Number.isFinite(p.homeScore)) totalAtFrom = p.awayScore + p.homeScore;
    }
    const spanSec = nowElapsedSec - from;
    return { rate: perMinute(currentTotal - totalAtFrom, spanSec), points: currentTotal - totalAtFrom, spanSec };
  }

  // Segundos que quedan del tiempo programado en el segundo t de juego
  // (en prórroga, hasta el final de la prórroga en curso).
  function remainingAtSec(t) {
    if (t < REG_GAME_SEC) return REG_GAME_SEC - t;
    const k = Math.floor((t - REG_GAME_SEC) / OT_SEC) + 1;
    return REG_GAME_SEC + k * OT_SEC - t;
  }

  /*
   * Evolución de la proyección del total, reconstruida con la jugada a jugada:
   * un punto cada `stepSec` desde el inicio hasta `untilSec` (incluido).
   * Cada punto es lo que la app habría mostrado en ese momento.
   */
  function projectionTimeline(plays, opts) {
    const step = opts.stepSec || 60;
    const until = opts.untilSec;
    const tl = [];
    for (const p of plays || []) {
      const t = playElapsedSec(p);
      if (t === null || !Number.isFinite(p.awayScore) || !Number.isFinite(p.homeScore)) continue;
      tl.push([t, p.awayScore, p.homeScore]);
    }
    const out = [];
    let j = 0, a = 0, h = 0;
    const times = [];
    for (let t = step; t < until; t += step) times.push(t);
    if (until > 0) times.push(until);
    for (const t of times) {
      while (j < tl.length && tl[j][0] <= t) { a = tl[j][1]; h = tl[j][2]; j++; }
      const isEnd = opts.final && t === until;
      const p = projectTotal({ points: a + h, elapsedSec: t, remainingSec: isEnd ? 0 : remainingAtSec(t), line: opts.line, margin: a - h, config: opts.config });
      if (isEnd) {
        // Partido terminado: el total es seguro
        const won = Number.isFinite(opts.line) && opts.line > 0 ? (a + h > opts.line ? 1 : 0) : null;
        out.push({ t, aPts: a, hPts: h, pts: a + h, proj: a + h, low: a + h, high: a + h, low90: a + h, high90: a + h, pOver: won });
      } else {
        out.push({ t, aPts: a, hPts: h, pts: a + h, proj: p.adjusted, low: p.low, high: p.high, low90: p.low90, high90: p.high90, pOver: p.pOver });
      }
    }
    return out;
  }

  // PPM por periodo con la duración real jugada (el periodo en curso solo
  // cuenta los segundos transcurridos).
  function periodBreakdown(awayLs, homeLs, clock) {
    const n = Math.max(awayLs.length, homeLs.length);
    const rows = [];
    for (let i = 0; i < n; i++) {
      const pts = (awayLs[i] || 0) + (homeLs[i] || 0);
      const isCurrent = clock.state === 'in' && !clock.inBreak && i === clock.period - 1;
      const sec = isCurrent ? clock.periodElapsedSec : periodLengthSec(i + 1);
      rows.push({ label: periodLabel(i), points: pts, seconds: sec, ppm: perMinute(pts, sec), isCurrent });
    }
    return rows;
  }

  // Mitades reglamentarias (H1 = Q1+Q2, H2 = Q3+Q4). Las prórrogas van aparte.
  function halves(periods) {
    const sum = (a, b) => periods.slice(a, b).reduce((acc, p) => ({
      points: acc.points + p.points,
      seconds: acc.seconds + p.seconds,
      isCurrent: acc.isCurrent || p.isCurrent
    }), { points: 0, seconds: 0, isCurrent: false });
    const HALF_SEC = 1440; // 24 min reglamentarios por mitad
    const out = [];
    if (periods.length >= 1) {
      const h = sum(0, 2);
      h.ppm = perMinute(h.points, h.seconds);
      if (periods.length === 1 && h.ppm !== null) {
        h.projectedPts = Math.round(h.ppm * (HALF_SEC / 60));
        h.isProjected = true;
      }
      out.push(Object.assign({ label: 'H1' }, h));
    }
    if (periods.length >= 3) {
      const h = sum(2, 4);
      h.ppm = perMinute(h.points, h.seconds);
      if (periods.length === 3 && h.ppm !== null) {
        h.projectedPts = Math.round(h.ppm * (HALF_SEC / 60));
        h.isProjected = true;
      }
      out.push(Object.assign({ label: 'H2' }, h));
    }
    if (periods.length >= 5) {
      const h = sum(4, periods.length);
      h.ppm = perMinute(h.points, h.seconds);
      out.push(Object.assign({ label: 'OT' }, h));
    }
    return out;
  }

  function paceTier(ppm, priorTotal) {
    // Clasifica respecto a lo esperado para este partido (no contra un umbral fijo).
    const expected = priorTotal / (REG_GAME_SEC / 60);
    const diff = (ppm - expected) / expected;
    if (diff <= -0.05) return 'low';
    if (diff >= 0.05) return 'high';
    return 'mid';
  }

  const api = {
    CONFIG, REG_GAME_SEC,
    parseClock, clockRemainingSec, gameClock, periodLabel, periodLengthSec, secondsBeforePeriod,
    parseTeamBox, teamPossessions, gamePossessions, trueShooting, expectedPoints,
    quarterState, quarterShifts, quarterMarket, expectedValue, fairFromOdds,
    periodProjections, convolve, distMean, distQuantile, normDist, shiftDist,
    projectionTimeline, remainingAtSec, refreshDelay, REFRESH, consistentLinescores, winProbability, handicapProb, handicapLadder, settleSignal,
    perMinute, projectTotal, probOver, parseCoreOdds, endgameAdjust, sigmaFor, normCdf, playElapsedSec, recentRate, periodBreakdown, halves, paceTier,
    paceZScore, poissonCdf, scoreRunStats, currentRun, bayesPosteriorRate, conditionalSigma, rangeAt
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NBAMetrics = api;
})(typeof window !== 'undefined' ? window : this);
