(function () {
  'use strict';

  const M = window.NBAMetrics;
  const API = window.NBAApi;

  const state = {
    fecha: null,          // null = jornada actual de ESPN; si no, 'YYYYMMDD'
    loading: false,
    timer: null,
    nextAt: 0,            // cuándo toca la próxima actualización automática
    delay: 0,
    lastOk: 0,            // última actualización correcta
    failures: 0,          // fallos seguidos (para espaciar los reintentos)
    rendered: false,      // tras la primera carga, sin animación de entrada
    filter: null,         // 'envivo' | 'porjugar' | 'finalizados' (null = automático)
    userChose: false,     // si el usuario eligió pestaña, no se cambia sola
    analyses: {},         // último análisis de cada partido (para la calculadora)
    calc: {},             // valores escritos en la calculadora de cada partido
    hcp: {}               // línea y cuotas escritas en el panel de hándicap
  };

  // ── Utilidades ────────────────────────────────────────────────────────

  const esc = v => String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const num = (v, d) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : Number(v).toFixed(d === undefined ? 1 : d));
  const pct = v => (v === null || !Number.isFinite(v) ? '–' : (v * 100).toFixed(1) + '%');
  const signed = (v, d) => (v === null || !Number.isFinite(v) ? '–' : (v > 0 ? '+' : '') + Number(v).toFixed(d === undefined ? 1 : d));
  const mmss = sec => {
    const s = Math.max(0, Math.round(sec));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };

  function ymd(date) {
    return date.getFullYear() + String(date.getMonth() + 1).padStart(2, '0') + String(date.getDate()).padStart(2, '0');
  }
  function parseYmd(s) {
    return new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  }

  // ── Historial de la línea en vivo (para el gráfico) ───────────────────
  // ESPN no da el historial: se guarda lo visto en este navegador. Si el
  // almacenamiento no está disponible, se conserva solo en memoria.
  // Además se mezcla con lo grabado por tools/record-live.js (data/live-lines.js).
  const liveMem = {};
  function storedHistory(id) {
    try {
      const raw = localStorage.getItem('nba-live-line-' + id);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* sin almacenamiento */ }
    return liveMem[id] || [];
  }
  // Formato: [[segundo, línea], ...]. Cada valor rige hasta el punto siguiente;
  // un tramo con el mismo valor se guarda como [inicio] + [última vez visto],
  // para no dibujar la línea donde no se observó (p. ej. con el PC suspendido).
  function compressRuns(points) {
    return points.filter((p, i) => {
      const prev = points[i - 1], next = points[i + 1];
      return !(prev && next && prev[1] === p[1] && next[1] === p[1]);
    });
  }
  function liveHistory(id) {
    const recorded = (window.NBALiveLines && window.NBALiveLines[id]) || [];
    const merged = recorded.concat(storedHistory(id)).sort((x, y) => x[0] - y[0]);
    return compressRuns(merged.filter((p, i) => i === 0 || p[0] !== merged[i - 1][0] || p[1] !== merged[i - 1][1]));
  }
  function recordLiveLine(id, t, line) {
    const h = storedHistory(id);
    const last = h[h.length - 1];
    if (last && t < last[0]) return h;        // nunca hacia atrás en el tiempo
    const prev = h[h.length - 2];
    if (last && last[1] === line && prev && prev[1] === line) last[0] = Math.round(t);   // alargar el tramo
    else if (!last || last[0] !== Math.round(t) || last[1] !== line) h.push([Math.round(t), line]);
    liveMem[id] = h;
    try { localStorage.setItem('nba-live-line-' + id, JSON.stringify(h)); } catch (e) { /* solo memoria */ }
    return h;
  }

  // ── Extracción de datos de ESPN ───────────────────────────────────────

  function sides(comp) {
    return {
      home: comp.competitors.find(c => c.homeAway === 'home'),
      away: comp.competitors.find(c => c.homeAway === 'away')
    };
  }

  const linescores = c => (c && c.linescores ? c.linescores.map(q => Number(q.value !== undefined ? q.value : q.displayValue) || 0) : []);

  function overUnder(comp, summary) {
    const pc = summary && summary.pickcenter;
    const sp = o => (Number.isFinite(o.spread) ? o.spread : null);
    if (pc && pc.length && Number.isFinite(pc[0].overUnder)) return { value: pc[0].overUnder, spread: sp(pc[0]), provider: pc[0].provider && pc[0].provider.name };
    const od = comp.odds && comp.odds[0];
    if (od && Number.isFinite(od.overUnder)) return { value: od.overUnder, spread: sp(od), provider: od.provider && od.provider.name };
    return null;
  }

  function teamBoxes(summary) {
    const teams = summary && summary.boxscore && summary.boxscore.teams;
    if (!teams || teams.length !== 2) return null;
    const out = {};
    teams.forEach(t => { out[t.homeAway] = M.parseTeamBox(t.statistics); });
    return out.home && out.away ? out : null;
  }

  // ── Cálculo de todas las métricas de un partido ───────────────────────

  function analyze(ev, summary, odds) {
    const comp = ev.competitions[0];
    const { home, away } = sides(comp);
    const clock = M.gameClock(ev.status, summary && summary.plays);
    const aPts = Number(away && away.score) || 0;
    const hPts = Number(home && home.score) || 0;
    const total = aPts + hPts;
    const ou = overUnder(comp, summary);
    const priorTotal = ou ? ou.value : M.CONFIG.leagueAvgTotal;

    // Parciales coherentes con el marcador (ESPN a veces los actualiza a destiempo)
    const aLs = M.consistentLinescores(linescores(away), aPts, clock.period);
    const hLs = M.consistentLinescores(linescores(home), hPts, clock.period);
    const periods = M.periodBreakdown(aLs, hLs, clock);
    const result = {
      ev, comp, home, away, clock, aPts, hPts, total, ou, priorTotal, aLs, hLs,
      periods, halves: M.halves(periods),
      ppm: M.perMinute(total, clock.elapsedSec),
      qState: M.quarterState(clock, aLs, hLs)
    };
    // Contexto del partido (línea O/U y spread previos) para los mercados de cuarto
    if (result.qState && ou) Object.assign(result.qState, M.quarterShifts(result.qState.remSec, ou.value, ou.spread, window.NBAQuarterDist && window.NBAQuarterDist.leagueAvgTotal));

    if (clock.state === 'in') {
      // Modelo validado: lo que falta al ritmo de la línea + ajuste final, con
      // rangos medidos por minuto y diferencia. El modo bayesiano (que daba
      // 33–43 % de peso al ritmo en vivo) y la σ condicional se retiraron en
      // dic-2026: con 845 partidos de validación el bayesiano tenía más error
      // (RMSE 13.99 frente a 13.58 en 2025-26; 13.65 frente a 13.23 en 2026-27)
      // y su P(Over) se pasaba de confiada (decía 80–90 % y ocurría el 79–81 %).
      result.projection = M.projectTotal({
        points: total, elapsedSec: clock.elapsedSec, remainingSec: clock.remainingSec,
        line: ou && ou.value, margin: aPts - hPts
      });
      // Z-score del ritmo: solo informativo, no entra en la proyección
      result.paceZ = clock.elapsedSec > 0 ? M.paceZScore({ elapsedSec: clock.elapsedSec, points: total, line: ou && ou.value }) : null;
      result.recent = summary ? M.recentRate(summary.plays, clock.elapsedSec, total) : null;
      if (summary && summary.plays && summary.plays.length) {
        result.scoreRun = M.scoreRunStats({ plays: summary.plays, elapsedSec: clock.elapsedSec, line: ou && ou.value });
      }
      // La proyección usa la línea previa (así se calibró); la línea en vivo
      // se muestra al lado para compararla.
      if (odds && odds.live) {
        result.liveLine = odds.live;
        result.pOverLive = M.probOver(result.projection, odds.live.line);
        recordLiveLine(ev.id, clock.elapsedSec, odds.live.line);
      }
    }

    // Probabilidad de victoria y margen final del local (antes y durante el partido)
    if (clock.state !== 'post') {
      result.win = M.winProbability({
        margin: hPts - aPts,
        remainingSec: clock.state === 'pre' ? M.REG_GAME_SEC : clock.remainingSec,
        spread: ou ? ou.spread : null
      });
      // Referencia: la probabilidad que publica ESPN (última jugada registrada)
      const wp = summary && summary.winprobability;
      if (wp && wp.length && Number.isFinite(wp[wp.length - 1].homeWinPercentage)) result.espnWin = wp[wp.length - 1].homeWinPercentage;
    }

    // Proyección de cada cuarto y de cada mitad (antes y durante el partido)
    if (clock.state !== 'post' && window.NBAQuarterDist) {
      result.periodProj = M.periodProjections(window.NBAQuarterDist, {
        clock, awayLs: aLs, homeLs: hLs,
        line: ou ? ou.value : null, spread: ou ? ou.spread : null
      });
      // Mitad con un solo cuarto jugado: la proyección del panel Pts/min usa la
      // misma distribución calibrada que "Por cuarto y por mitad" (lo anotado +
      // lo esperado del cuarto que falta), no el ritmo del primer cuarto × 2.
      result.halves.forEach((h, i) => {
        const ph = result.periodProj && result.periodProj.halves[i];
        if (h.isProjected && ph) h.projectedPts = Math.round(ph.total.mean);
      });
    }

    // Evolución de la proyección, reconstruida con la jugada a jugada
    if (clock.state !== 'pre' && summary && summary.plays && clock.elapsedSec > 0) {
      result.timeline = M.projectionTimeline(summary.plays, {
        line: ou && ou.value, stepSec: 60, untilSec: clock.elapsedSec, final: clock.state === 'post'
      });
      // La jugada a jugada llega 20–30 s después que el marcador (medido): el punto
      // actual del gráfico se calcula con el marcador, igual que la cifra grande.
      if (clock.state === 'in' && result.projection && result.timeline.length) {
        const p = result.projection, last = result.timeline[result.timeline.length - 1];
        Object.assign(last, { t: clock.elapsedSec, aPts, hPts, pts: total, proj: p.adjusted, low: p.low, high: p.high, low90: p.low90, high90: p.high90, pOver: p.pOver });
      }
      result.liveHistory = liveHistory(ev.id);
    }

    const box = teamBoxes(summary);
    if (box && clock.elapsedSec > 0) {
      const poss = M.gamePossessions(box.away, box.home);
      const mins = clock.elapsedSec / 60;
      result.box = box;
      result.poss = poss;
      result.pace = poss > 0 ? (poss / mins) * 48 : null;
      result.ortg = poss > 0 ? (total / 2 / poss) * 100 : null; // puntos por 100 posesiones (media de ambos)
      result.teams = ['away', 'home'].map(side => {
        const b = box[side];
        const pts = side === 'away' ? aPts : hPts;
        const c = side === 'away' ? away : home;
        const tp = M.teamPossessions(b, side === 'away' ? box.home : box.away);
        const xp = M.expectedPoints(b);
        return {
          abbr: c.team.abbreviation, pts, poss: tp,
          ortg: tp > 0 ? (pts / tp) * 100 : null,
          ts: M.trueShooting(pts, b),
          xPts: xp, luck: pts - xp, tov: b.tov, oreb: b.oreb, fta: b.fta
        };
      });
      result.luck = result.teams[0].luck + result.teams[1].luck;
    }
    return result;
  }

  // ── Render ────────────────────────────────────────────────────────────

  function statusInfo(a) {
    const st = a.ev.status;
    const c = a.clock;
    if (c.state === 'pre') {
      const t = new Date(a.ev.date);
      return { cls: 'badge-scheduled', badge: 'Por jugar', detail: t.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' }) };
    }
    if (c.state === 'post') {
      return { cls: 'badge-final', badge: c.period > 4 ? 'Final/' + M.periodLabel(c.period - 1) : 'Final', detail: '' };
    }
    if (c.name === 'STATUS_HALFTIME') return { cls: 'badge-break', badge: 'Descanso', detail: 'Fin Q2' };
    if (c.name === 'STATUS_END_PERIOD') return { cls: 'badge-break', badge: 'Pausa', detail: 'Fin ' + M.periodLabel(c.period - 1) };
    // Si ESPN dejó el reloj atascado, se muestra el corregido con la jugada a jugada
    const shown = c.clockCorrected ? mmss(M.periodLengthSec(c.period) - c.periodElapsedSec) + '*' : esc(st.displayClock);
    return { cls: 'badge-live', badge: '● En vivo', detail: M.periodLabel(c.period - 1) + ' · ' + shown };
  }

  function teamRow(c, record, pts, a, isWinner) {
    const scoreCls = a.clock.state === 'post' ? (isWinner ? 'winner' : 'loser') : '';
    const score = a.clock.state === 'pre' ? '<span class="team-score pending">–</span>' : `<span class="team-score ${scoreCls}">${pts}</span>`;
    return `
      <div class="team-row">
        <span class="team-abbr">${esc(c.team.abbreviation)}</span>
        <div class="team-info">
          <span class="team-fullname">${esc(c.team.displayName)}</span>
          ${record ? `<span class="team-record">${esc(record)}</span>` : ''}
        </div>
        ${score}
      </div>`;
  }

  function linescoreTable(a) {
    if (!a.periods.length) return '';
    const aLs = a.aLs, hLs = a.hLs;
    const post = a.clock.state === 'post';
    const rows = [
      { abbr: a.away.team.abbreviation, ls: aLs, tot: a.aPts, win: a.away.winner },
      { abbr: a.home.team.abbreviation, ls: hLs, tot: a.hPts, win: a.home.winner }
    ];
    const head = '<th class="team-col"></th>' + a.periods.map(p => `<th class="${p.isCurrent ? 'cur' : ''}">${p.label}</th>`).join('') + '<th class="tot-col">TOT</th>';
    const body = rows.map(r => `<tr><td class="abbr">${esc(r.abbr)}</td>` +
      a.periods.map((p, i) => `<td class="${p.isCurrent ? 'cur' : ''}">${r.ls[i] !== undefined ? r.ls[i] : '–'}</td>`).join('') +
      `<td class="tot ${post ? (r.win ? 'win' : 'lose') : ''}">${r.tot}</td></tr>`).join('');
    const sum = '<tr class="sum-row"><td class="abbr">SUM</td>' +
      a.periods.map(p => `<td class="${p.isCurrent ? 'cur' : ''}">${p.points}</td>`).join('') +
      `<td class="tot">${a.total}</td></tr>`;
    return `<table class="q-table"><thead><tr>${head}</tr></thead><tbody>${body}${sum}</tbody></table>`;
  }

  // Nota desplegable (ⓘ): mantiene el tablero compacto sin perder la explicación
  function info(text) {
    return `<details class="info"><summary aria-label="Cómo se calcula">ⓘ</summary><div class="info-body">${text}</div></details>`;
  }

  function tile(label, value, unit, sub, cls) {
    return `
      <div class="tile ${cls || ''}">
        <div class="tile-label">${label}</div>
        <div class="tile-value">${value}${unit ? `<span class="unit">${unit}</span>` : ''}</div>
        ${sub ? `<div class="tile-sub">${sub}</div>` : ''}
      </div>`;
  }

  function paceSection(a) {
    const expPpm = a.priorTotal / 48;
    const ouTxt = a.ou ? `O/U ${num(a.ou.value, 1)}` : `media liga ${a.priorTotal}`;
    const tier = a.ppm !== null ? M.paceTier(a.ppm, a.priorTotal) : 'mid';
    const tierTxt = { low: 'Por debajo de lo esperado', mid: 'En línea con lo esperado', high: 'Por encima de lo esperado' }[tier];
    const tiles = [
      tile('Pts / min', num(a.ppm, 2), '', `esperado ${num(expPpm, 2)} (${ouTxt})`, a.clock.state === 'in' ? 'pace-' + tier : '')
    ];
    if (a.recent && a.recent.rate !== null) {
      tiles.push(tile(`Últimos ${num(a.recent.spanSec / 60, 0)} min`, num(a.recent.rate, 2), 'p/m', `${a.recent.points} pts`));
    }
    if (a.pace !== null && a.pace !== undefined) {
      tiles.push(tile('Posesiones / 48', num(a.pace, 1), '', `${num(a.poss, 1)} posesiones jugadas`));
      tiles.push(tile('Pts / 100 pos.', num(a.ortg, 1), '', 'eficiencia media de ambos'));
    }
    return `
      <section class="block">
        <div class="block-title">Ritmo · ${mmss(a.clock.elapsedSec)} jugados
          ${a.clock.state === 'in' && a.ppm !== null ? `<span class="tag tag-${tier}">${tierTxt}</span>` : ''}
        </div>
        <div class="tiles">${tiles.join('')}</div>
      </section>`;
  }

  function projectionSection(a) {
    const p = a.projection;
    if (!p) return '';
    const line = a.ou ? a.ou.value : null;
    const diff = line !== null ? p.adjusted - line : null;
    const lean = diff === null ? '' : diff > 0 ? 'over' : 'under';
    const lo = p.low90 - 4, hi = p.high90 + 4;
    const pos = v => Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100));
    const band = (a1, b1, cls) => `<div class="range-band ${cls}" style="left:${pos(a1).toFixed(1)}%;width:${(pos(b1) - pos(a1)).toFixed(1)}%"></div>`;
    // La etiqueta de la línea se alinea hacia dentro si la marca queda en un borde
    const lp = line !== null ? pos(line) : 0;
    const marker = line !== null ? `<div class="range-line" style="left:${lp.toFixed(1)}%" title="Línea O/U"><span class="${lp < 12 ? 'al-left' : lp > 88 ? 'al-right' : ''}">O/U ${num(line, 1)}</span></div>` : '';
    const overTxt = p.pOver === null ? '' : `
          <div class="proj-prob">
            <div class="prob-caption">vs línea previa ${num(line, 1)}</div>
            <div class="prob-row"><span>Over</span><strong class="lean-over">${pct(p.pOver)}</strong></div>
            <div class="prob-bar"><div style="width:${(p.pOver * 100).toFixed(1)}%"></div></div>
            <div class="prob-row"><span>Under</span><strong class="lean-under">${pct(1 - p.pOver)}</strong></div>
          </div>`;
    const cal = M.CONFIG.calibrated;
    const calNote = cal
      ? `Calibrado con ${cal.games} partidos de temporada regular (${esc(M.CONFIG.calibratedSeason || '')}). ${p.liveWeight > 0 ? '' : 'En esos datos, el ritmo en vivo no predijo lo que faltaba: los minutos restantes se proyectan al ritmo de la línea. '}Los rangos de 68 % y 90 % se miden con los errores reales en cada minuto y según la diferencia en el marcador, así que su cobertura se mantiene durante todo el partido. La "Lineal" se muestra solo como referencia.`
      : 'Modelo sin calibrar: parámetros estimados.';
    return `
      <section class="block">
        <div class="block-title">Proyección del total · quedan ${mmss(a.clock.remainingSec)}${info(calNote)}</div>
        <div class="proj">
          <div class="proj-main">
            <div class="proj-value">${num(p.adjusted, 1)}</div>
            <div class="proj-caption">68 %: ${num(p.low, 0)}–${num(p.high, 0)} · 90 %: ${num(p.low90, 0)}–${num(p.high90, 0)}</div>
          </div>
          ${overTxt}
          <div class="proj-side">
            ${line !== null ? `<div><span>Línea previa ${esc(a.ou.provider || '')}</span><strong>${num(line, 1)}</strong></div>
            <div><span>Proyección − línea previa</span><strong class="lean-${lean}">${signed(diff, 1)}</strong></div>` : ''}
            ${a.liveLine ? `<div title="Línea en vivo publicada por ESPN (puede llevar hasta ~2 min de retraso)"><span>Línea en vivo ${esc(a.liveLine.provider)}</span><strong>${num(a.liveLine.line, 1)}</strong></div>
            <div><span>Proyección − línea en vivo</span><strong class="lean-${p.adjusted - a.liveLine.line > 0 ? 'over' : 'under'}">${signed(p.adjusted - a.liveLine.line, 1)}</strong></div>
            <div><span>P(Over ${num(a.liveLine.line, 1)})</span><strong>${pct(a.pOverLive)}</strong></div>` : ''}
            <div><span>Lineal (ritmo actual)</span><strong>${num(p.linear, 1)}</strong></div>
            ${p.liveWeight > 0 ? `<div><span>Peso del ritmo en vivo</span><strong>${pct(p.liveWeight)}</strong></div>` : ''}
            ${p.endgame ? `<div><span>Ajuste final (faltas/OT)</span><strong>${signed(p.endgame, 1)}</strong></div>` : ''}
          </div>
        </div>
        <div class="range">
          ${band(p.low90, p.high90, 'b90')}
          ${band(p.low, p.high, 'b68')}
          <div class="range-point" style="left:${pos(p.adjusted).toFixed(1)}%"></div>
          ${marker}
        </div>
      </section>`;
  }

  function finalSection(a) {
    if (a.clock.state !== 'post' || !a.ou) return '';
    const diff = a.total - a.ou.value;
    const res = diff > 0 ? 'Over' : diff < 0 ? 'Under' : 'Push';
    return `
      <section class="block">
        <div class="block-title">Resultado frente a la línea</div>
        <div class="tiles">
          ${tile('Total final', a.total, '', `${num(a.clock.elapsedSec / 60, 0)} min jugados`)}
          ${tile('Línea O/U', num(a.ou.value, 1), '', esc(a.ou.provider || ''))}
          ${tile('Diferencia', signed(diff, 1), '', res, 'lean-' + res.toLowerCase())}
        </div>
      </section>`;
  }

  function preSection(a) {
    if (a.clock.state !== 'pre') return '';
    if (!a.ou) return '';
    return `
      <section class="block">
        <div class="block-title">Antes del partido</div>
        <div class="tiles">
          ${tile('Línea O/U', num(a.ou.value, 1), '', esc(a.ou.provider || ''))}
          ${tile('Ritmo implícito', num(a.ou.value / 48, 2), 'p/m', 'si se cumple la línea')}
        </div>
      </section>`;
  }

  function teamsSection(a) {
    if (!a.teams) return '';
    const rows = a.teams.map(t => `
      <tr>
        <td class="abbr">${esc(t.abbr)}</td>
        <td>${num(t.poss, 1)}</td>
        <td>${num(t.ortg, 1)}</td>
        <td>${pct(t.ts)}</td>
        <td>${num(t.xPts, 1)}</td>
        <td class="${t.luck > 0 ? 'pos' : t.luck < 0 ? 'neg' : ''}">${signed(t.luck, 1)}</td>
        <td>${t.tov}</td>
        <td>${t.oreb}</td>
        <td>${t.fta}</td>
      </tr>`).join('');
    const luckNote = a.clock.state === 'in' && Math.abs(a.luck) >= 8
      ? `<p class="note">El acierto de tiro va ${a.luck > 0 ? 'por encima' : 'por debajo'} de la media de liga en ${num(Math.abs(a.luck), 1)} pts combinados: el ritmo actual podría ${a.luck > 0 ? 'bajar' : 'subir'}.</p>`
      : '';
    return `
      <section class="block">
        <div class="block-title">Eficiencia por equipo</div>
        <div class="table-scroll">
          <table class="team-table">
            <thead><tr>
              <th></th>
              <th title="Posesiones estimadas">Pos</th>
              <th title="Puntos por 100 posesiones">Pts/100</th>
              <th title="True shooting %">TS%</th>
              <th title="Puntos esperados con % medio de liga">xPts</th>
              <th title="Puntos reales − esperados">Real−xPts</th>
              <th title="Pérdidas">PÉR</th>
              <th title="Rebotes ofensivos">RO</th>
              <th title="Tiros libres intentados">TLI</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        ${luckNote}
      </section>`;
  }

  // Tabla: proyección de puntos por cuarto y por mitad (total, visitante, local)
  function periodProjSection(a) {
    const pp = a.periodProj;
    if (!pp) return '';
    const cols = pp.quarters.concat(pp.halves);
    const tag = { final: 'Final', live: 'En juego', future: 'Por jugar' };
    const cell = (c, key) => {
      const s = c[key];
      if (c.status === 'final') return `<td class="pp-final"><strong>${Math.round(s.mean)}</strong><span>real</span></td>`;
      return `<td class="pp-${c.status}"><strong>${num(s.mean, 1)}</strong><span>${s.lo}–${s.hi}</span></td>`;
    };
    const rows = [
      ['Total', 'total'],
      [a.away.team.abbreviation, 'away'],
      [a.home.team.abbreviation, 'home']
    ];
    const ppCtx = a.ou ? `ajustado a la línea O/U ${num(a.ou.value, 1)}${a.ou.spread !== null ? ` y spread ${signed(a.ou.spread, 1)}` : ''}` : 'sin línea del partido: promedios de la liga';
    const ppNote = `Puntos esperados y, debajo, el rango del 80 %, ${ppCtx}. En el cuarto en curso se suma lo ya anotado. Las prórrogas no entran aquí: la suma de los cuartos puede quedar 1–3 pts por debajo de la proyección del total. Validado con 410 partidos de 2025-26: sesgo ≈ 0 y el rango contuvo el resultado el 79–83 % de las veces.`;
    return `
      <section class="block">
        <div class="block-title">Por cuarto y por mitad <span class="title-hint">esperado · rango 80 %</span>${info(ppNote)}</div>
        <div class="table-scroll">
          <table class="pp-table">
            <thead><tr><th></th>${cols.map((c, i) => `<th class="${i === 4 ? 'pp-sep' : ''}">${c.label}<span class="pp-tag pp-tag-${c.status}">${tag[c.status]}</span></th>`).join('')}</tr></thead>
            <tbody>${rows.map(([label, key]) => `<tr class="${key === 'total' ? 'pp-total' : ''}"><th scope="row">${esc(label)}</th>${cols.map((c, i) => cell(c, key).replace('<td class="', `<td class="${i === 4 ? 'pp-sep ' : ''}`)).join('')}</tr>`).join('')}</tbody>
          </table>
        </div>
      </section>`;
  }

  // Franja: probabilidad de victoria, margen proyectado y spread
  function winSection(a) {
    const w = a.win;
    if (!w) return '';
    const A = esc(a.away.team.abbreviation), H = esc(a.home.team.abbreviation);
    const pa = w.pAway, ph = w.pHome;
    const lead = w.mean >= 0 ? H : A;
    const m = Math.abs(w.mean);
    const range = `${w.lo >= 0 ? H + ' +' + num(w.lo, 0) : A + ' +' + num(-w.lo, 0)} a ${w.hi >= 0 ? H + ' +' + num(w.hi, 0) : A + ' +' + num(-w.hi, 0)}`;
    const sp = a.ou && a.ou.spread !== null ? a.ou.spread : null;
    const spTxt = sp === null ? '' : `<div class="win-stat"><span>${H} ${signed(sp, 1)} cubre</span><strong>${pct(w.pHomeCover)}</strong></div>`;
    const espn = a.espnWin !== undefined ? `<div class="win-stat" title="Probabilidad que publica ESPN (puede ir 20–30 s por detrás)"><span>ESPN</span><strong>${H} ${pct(a.espnWin)}</strong></div>` : '';
    const note = `Margen final = margen actual + lo que el spread previo anticipa para el tiempo que queda, con una incertidumbre que se reduce al acercarse el final (estilo Inpredictable). Calibrado con ${(window.NBAWinProbCal && window.NBAWinProbCal.games) || 1227} partidos de 2025-26; en validación, Brier 0.106 frente a 0.138 sin usar el spread. Aviso: al final de la temporada pasada los favoritos ganaron más de lo previsto (77 % frente a 65 %): conviene recalibrar cada mes.`;
    return `
      <section class="win-strip" aria-label="Probabilidad de victoria">
        <div class="win-teams">
          <span class="win-team ${pa >= ph ? 'lead' : ''}"><b>${A}</b> ${pct(pa)}</span>
          <div class="win-bar" role="img" aria-label="${A} ${pct(pa)}, ${H} ${pct(ph)}">
            <div class="win-a ${pa >= ph ? 'lead' : ''}" style="width:${(pa * 100).toFixed(1)}%"></div>
            <div class="win-h ${ph > pa ? 'lead' : ''}" style="width:${(ph * 100).toFixed(1)}%"></div>
          </div>
          <span class="win-team ${ph > pa ? 'lead' : ''}">${pct(ph)} <b>${H}</b></span>
        </div>
        <div class="win-stats">
          <div class="win-stat"><span>Margen proyectado</span><strong>${m < 0.05 ? 'Empate' : lead + ' +' + num(m, 1)}</strong></div>
          <div class="win-stat"><span>Rango 80 %</span><strong>${range}</strong></div>
          ${spTxt}
          ${espn}
          ${info(note)}
        </div>
      </section>`;
  }

  function chartSection(a) {
    if (!a.timeline || !window.NBAChart) return '';
    const title = a.clock.state === 'post' ? 'Cómo evolucionó la proyección' : 'Proyección en vivo · minuto a minuto';
    return `
      <section class="block">
        <div class="block-title">${title}</div>
        <div class="chart" data-chart="${esc(a.ev.id)}"></div>
      </section>`;
  }

  function drawCharts() {
    document.querySelectorAll('[data-chart]').forEach(host => {
      const a = state.analyses[host.dataset.chart];
      if (!a || !a.timeline) return;
      window.NBAChart.render(host, {
        timeline: a.timeline,
        preLine: a.ou ? a.ou.value : null,
        liveHistory: a.liveHistory || [],
        liveFresh: !!a.liveLine,   // leída en esta actualización: puede prolongarse hasta ahora
        final: a.clock.state === 'post' ? a.total : null,
        away: a.away.team.abbreviation,
        home: a.home.team.abbreviation
      });
    });
  }

  // ── Calculadora de mercados de cuarto ─────────────────────────────────

  function calcSides(a, type, line) {
    const H = a.home.team.abbreviation, A = a.away.team.abbreviation;
    if (type === 'spread') {
      const l = Number.isFinite(line) ? line : null;
      return [`${H} ${l === null ? '' : signed(l, 1)}`, `${A} ${l === null ? '' : signed(-l, 1)}`];
    }
    return ['Más', 'Menos'];
  }

  function calcResultHTML(a, v) {
    const qs = a.qState;
    const D = window.NBAQuarterDist;
    const line = parseFloat(v.line);
    if (!Number.isFinite(line)) return '<p class="note">Escribe la línea y las dos cuotas tal como las ves ahora.</p>';
    const r = M.quarterMarket(D, qs, { type: v.type, line });
    const o1 = parseFloat(v.o1), o2 = parseFloat(v.o2);
    const fair = M.fairFromOdds(o1, o2);
    const [s1, s2] = calcSides(a, v.type, line);
    const row = (label, p, odds, fairP) => {
      const ev = M.expectedValue(p, r.pPush, odds);
      const cls = ev === null ? '' : ev > 0 ? 'pos' : 'neg';
      return `<tr>
        <td class="abbr">${esc(label)}</td>
        <td>${pct(p)}</td>
        <td>${p > 0 ? num(1 / p, 2) : '–'}</td>
        <td>${fairP === undefined ? '–' : pct(fairP)}</td>
        <td>${Number.isFinite(odds) ? num(odds, 2) : '–'}</td>
        <td class="ev ${cls}">${ev === null ? '–' : signed(ev * 100, 1) + '%'}</td>
      </tr>`;
    };
    return `
      <div class="table-scroll">
        <table class="team-table calc-table">
          <thead><tr>
            <th></th>
            <th title="Probabilidad según la temporada 2025-26">Prob. modelo</th>
            <th title="Cuota sin margen que corresponde a esa probabilidad">Cuota justa</th>
            <th title="Probabilidad que implican las cuotas de la casa, sin su margen">Prob. casa</th>
            <th>Cuota</th>
            <th title="Ganancia media por unidad apostada">Valor</th>
          </tr></thead>
          <tbody>
            ${row(s1, r.pOver, o1, fair ? fair.p1 : undefined)}
            ${row(s2, r.pUnder, o2, fair ? fair.p2 : undefined)}
          </tbody>
        </table>
      </div>
      ${fair ? `<div class="calc-actions"><button class="btn" type="button" data-register="${esc(a.ev.id)}" title="Guarda esta cuota y la liquida sola al terminar el cuarto (pestaña Rendimiento)">Registrar señal</button><span class="calc-saved" id="calc-saved-${esc(a.ev.id)}"></span></div>` : ''}
      <p class="note">${r.pPush > 0 ? `Empate (devolución): ${pct(r.pPush)}. ` : ''}${fair ? `Margen de la casa: ${pct(fair.margin)}. ` : ''}Solo es válido si las cuotas son de este mismo momento del partido.
      ${a.ou ? `Usa lo anotado por la liga en este tramo, ajustado por la línea O/U${a.ou.spread !== null ? ' y el spread' : ''} del partido.` : 'Sin línea del partido: usa solo promedios de la liga.'}
      No conoce alineaciones, lesiones, faltas acumuladas ni ritmo del partido; con mucho tiempo por jugar, un "valor" alto suele indicar información que el modelo no tiene.</p>`;
  }

  function calcSection(a) {
    const qs = a.qState;
    if (!qs || !window.NBAQuarterDist) return '';
    const id = a.ev.id;
    const v = state.calc[id] || (state.calc[id] = { type: 'total', line: '', o1: '', o2: '' });
    const H = esc(a.home.team.abbreviation), A = esc(a.away.team.abbreviation);
    const opt = (val, txt) => `<option value="${val}"${v.type === val ? ' selected' : ''}>${txt}</option>`;
    const [s1, s2] = calcSides(a, v.type, parseFloat(v.line));
    const ctx = qs.remSec === 720 && qs.aPts === 0 && qs.hPts === 0
      ? `Q${qs.quarter} completo (aún no empieza)`
      : `Q${qs.quarter} · quedan ${mmss(qs.remSec)} · en el cuarto ${A} ${qs.aPts} – ${qs.hPts} ${H}`;
    return `
      <section class="block calc" data-ev="${esc(id)}">
        <div class="block-title">Calculadora de cuarto · ${ctx}</div>
        <div class="calc-form">
          <label>Mercado
            <select id="calc-type-${esc(id)}" data-f="type">
              ${opt('total', 'Total del cuarto')}
              ${opt('away', 'Total ' + A)}
              ${opt('home', 'Total ' + H)}
              ${opt('spread', 'Hándicap ' + H)}
            </select>
          </label>
          <label>Línea${v.type === 'spread' ? ` de ${H}` : ''}
            <input id="calc-line-${esc(id)}" data-f="line" inputmode="decimal" placeholder="${v.type === 'spread' ? '-21.5' : '62.5'}" value="${esc(v.line)}">
          </label>
          <label>Cuota ${esc(s1)}
            <input id="calc-o1-${esc(id)}" data-f="o1" inputmode="decimal" placeholder="1.72" value="${esc(v.o1)}">
          </label>
          <label>Cuota ${esc(s2)}
            <input id="calc-o2-${esc(id)}" data-f="o2" inputmode="decimal" placeholder="1.97" value="${esc(v.o2)}">
          </label>
        </div>
        <div class="calc-result" id="calc-res-${esc(id)}">${calcResultHTML(a, v)}</div>
      </section>`;
  }

  // Un solo listener para todas las calculadoras (las tarjetas se regeneran cada 30 s).
  function onCalcInput(e) {
    const box = e.target.closest('.calc');
    const field = e.target.dataset && e.target.dataset.f;
    if (!box || !field) return;
    const id = box.dataset.ev;
    const v = state.calc[id];
    v[field] = e.target.value.replace(',', '.');
    const a = state.analyses[id];
    if (!a) return;
    document.getElementById('calc-res-' + id).innerHTML = calcResultHTML(a, v);
    // Las etiquetas de los lados dependen del mercado y de la línea
    const [s1, s2] = calcSides(a, v.type, parseFloat(v.line));
    box.querySelector('[data-f="o1"]').parentElement.firstChild.textContent = 'Cuota ' + s1;
    box.querySelector('[data-f="o2"]').parentElement.firstChild.textContent = 'Cuota ' + s2;
    if (field === 'type') {
      box.querySelector('[data-f="line"]').placeholder = v.type === 'spread' ? '-21.5' : '62.5';
      box.querySelector('[data-f="line"]').parentElement.firstChild.textContent =
        v.type === 'spread' ? 'Línea de ' + a.home.team.abbreviation : 'Línea';
    }
  }

  // ── Hándicap del partido (líneas alternativas) ────────────────────────

  // Cuota justa con posible devolución: EV = p·c + push − 1 = 0 ⇒ c = (1 − push)/p
  const fairOdds = (p, push) => (p > 0 ? (1 - (push || 0)) / p : null);
  const oddsTxt = c => (c === null ? '–' : c > 100 ? '>100' : num(c, 2));

  function hcpCompareHTML(a, v) {
    const line = parseFloat(v.line);
    if (!Number.isFinite(line)) return '<p class="note">Escribe la línea de ' + esc(a.home.team.abbreviation) + ' y las dos cuotas tal como las ves en la casa para ver si hay valor.</p>';
    const r = M.handicapProb(a.win, line);
    const oH = parseFloat(v.oH), oA = parseFloat(v.oA);
    const fair = M.fairFromOdds(oH, oA);
    const H = a.home.team.abbreviation, A = a.away.team.abbreviation;
    const row = (label, p, odds, fairP) => {
      const ev = M.expectedValue(p, r.pPush, odds);
      const cls = ev === null ? '' : ev > 0 ? 'pos' : 'neg';
      return `<tr>
        <td class="abbr">${esc(label)}</td>
        <td>${pct(p)}</td>
        <td>${oddsTxt(fairOdds(p, r.pPush))}</td>
        <td>${fairP === undefined ? '–' : pct(fairP)}</td>
        <td>${Number.isFinite(odds) ? num(odds, 2) : '–'}</td>
        <td class="ev ${cls}">${ev === null ? '–' : signed(ev * 100, 1) + '%'}</td>
      </tr>`;
    };
    return `
      <div class="table-scroll">
        <table class="team-table calc-table">
          <thead><tr><th></th><th>Prob. modelo</th><th title="Cuota sin margen que corresponde a esa probabilidad">Cuota justa</th>
            <th title="Probabilidad que implican las cuotas de la casa, sin su margen">Prob. casa</th><th>Cuota</th><th title="Ganancia media por unidad apostada">Valor</th></tr></thead>
          <tbody>
            ${row(`${H} ${signed(line, 1)}`, r.pHome, oH, fair ? fair.p1 : undefined)}
            ${row(`${A} ${signed(-line, 1)}`, r.pAway, oA, fair ? fair.p2 : undefined)}
          </tbody>
        </table>
      </div>
      <p class="note">${r.pPush > 0 ? `Empate exacto (devolución): ${pct(r.pPush)}. ` : ''}${fair ? `Margen de la casa: ${pct(fair.margin)}. ` : ''}Solo vale con cuotas de este mismo momento del partido.</p>`;
  }

  function hcpSection(a) {
    const w = a.win;
    if (!w) return '';
    const id = a.ev.id;
    const v = state.hcp[id] || (state.hcp[id] = { line: '', oH: '', oA: '' });
    const H = esc(a.home.team.abbreviation), A = esc(a.away.team.abbreviation);
    const rows = M.handicapLadder(w, 6);
    const typed = parseFloat(v.line);
    const sp = w.spreadLine;
    const cell = (label, p, push, cls) => `
      <td class="hcp-side ${cls}"><span class="hcp-line">${label}</span><strong>${pct(p)}</strong><span class="hcp-odds">${oddsTxt(fairOdds(p, push))}</span></td>`;
    const gaps = rows.map(x => Math.abs(x.pHome - 0.5));
    const evenIdx = gaps.indexOf(Math.min(...gaps));
    const body = rows.map((r, i) => {
      const even = i === evenIdx;
      const tags = [even ? '<span class="hcp-tag">más pareja</span>' : '', sp !== null && r.line === sp ? '<span class="hcp-tag prev">spread previo</span>' : ''].join('');
      const fav = r.pAway > r.pHome ? 'fav-a' : 'fav-h';
      return `<tr class="${even ? 'even' : ''} ${r.line === typed ? 'typed' : ''}">
        ${cell(`${A} ${signed(-r.line, 1)}`, r.pAway, r.pPush, fav === 'fav-a' ? 'hi' : '')}
        ${cell(`${H} ${signed(r.line, 1)}`, r.pHome, r.pPush, fav === 'fav-h' ? 'hi' : '')}
        <td class="hcp-tags">${tags}</td>
      </tr>`;
    }).join('');
    const ctx = a.clock.state === 'pre' ? 'antes del partido' : `margen actual ${a.hPts - a.aPts === 0 ? 'empate' : (a.hPts > a.aPts ? H : A) + ' +' + Math.abs(a.hPts - a.aPts)}`;
    const note = `Probabilidad de que cada equipo cubra el hándicap del partido completo (prórroga incluida) y, debajo, la <strong>cuota justa</strong> (sin margen de la casa): si la casa paga más que eso, la apuesta tiene valor según el modelo. Usa el margen proyectado de la franja superior con la incertidumbre medida por minuto. En la línea del spread previo coincide con "cubre" de la franja. Las líneas ±0.5 equivalen a ganar el partido (no hay empates); para eso la franja usa un modelo afinado solo para la victoria, algo más preciso, y puede diferir unos puntos. Validado con 1,18 millones de pares estado-línea de 2025-26 y 2026-27: lo predicho y lo ocurrido difieren 0.7 % de media (0.8–0.9 % junto al spread). No conoce lesiones, faltas ni rotaciones: con mucho tiempo por jugar, una diferencia grande con la casa suele indicar información que el modelo no tiene.`;
    return `
      <section class="block hcp" data-ev="${esc(id)}">
        <div class="block-title">Hándicap <span class="title-hint">prob. de cubrir · cuota justa · ${ctx}</span>${info(note)}</div>
        <div class="table-scroll">
          <table class="hcp-table">
            <thead><tr><th>${A}</th><th>${H}</th><th></th></tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
        <div class="calc-form hcp-form">
          <label>Línea de ${H}
            <input id="hcp-line-${esc(id)}" data-h="line" inputmode="decimal" placeholder="${sp !== null ? signed(sp, 1) : '-5.5'}" value="${esc(v.line)}">
          </label>
          <label>Cuota ${H}
            <input id="hcp-oH-${esc(id)}" data-h="oH" inputmode="decimal" placeholder="1.90" value="${esc(v.oH)}">
          </label>
          <label>Cuota ${A}
            <input id="hcp-oA-${esc(id)}" data-h="oA" inputmode="decimal" placeholder="1.90" value="${esc(v.oA)}">
          </label>
        </div>
        <div class="calc-result" id="hcp-res-${esc(id)}">${hcpCompareHTML(a, v)}</div>
      </section>`;
  }

  function onHcpInput(e) {
    const field = e.target.dataset && e.target.dataset.h;
    const box = field && e.target.closest('.hcp');
    if (!box) return;
    const id = box.dataset.ev;
    const v = state.hcp[id], a = state.analyses[id];
    if (!v || !a || !a.win) return;
    v[field] = e.target.value.replace(',', '.');
    document.getElementById('hcp-res-' + id).innerHTML = hcpCompareHTML(a, v);
    const typed = parseFloat(v.line);
    const rows = M.handicapLadder(a.win, 6);
    box.querySelectorAll('.hcp-table tbody tr').forEach((tr, i) => tr.classList.toggle('typed', !!rows[i] && rows[i].line === typed));
  }

  function breakdownSection(a) {
    if (!a.periods.length || a.clock.state === 'pre') return '';
    const all = a.periods.concat(a.halves).filter(p => p.ppm !== null);
    const max = Math.max(0.1, ...all.map(p => p.ppm));
    const cell = (p, extra) => `
      <div class="bd-cell ${p.isCurrent ? 'current' : ''} ${p.isProjected ? 'projected' : ''} ${extra || ''}">
        <div class="bd-label">${p.label}${p.isProjected ? '<span class="bd-proj-tag">proy.</span>' : ''}</div>
        <div class="bd-ppm">${num(p.ppm, 2)}<span class="unit">p/m</span></div>
        ${p.isProjected
          ? `<div class="bd-pts">~${p.projectedPts} pts · ${mmss(p.seconds)} jug.</div>`
          : `<div class="bd-pts">${p.points} pts · ${mmss(p.seconds)}</div>`}
        <div class="bd-bar"><div style="width:${p.ppm === null ? 0 : ((p.ppm / max) * 100).toFixed(1)}%"></div></div>
      </div>`;
    return `
      <section class="block">
        <div class="block-title">Pts / min por periodo</div>
        <div class="bd-grid">${a.periods.map(p => cell(p)).join('')}</div>
        <div class="bd-grid halves">${a.halves.map(h => cell(h, 'half')).join('')}</div>
      </section>`;
  }

  /*
   * Tarjeta de partido.
   *  - En vivo / terminado: tablero en una sola pantalla (cabecera con marcador
   *    y parciales; debajo, paneles en rejilla). Ver .dash en styles.css.
   *  - Por jugar: tarjeta compacta (hora, línea y proyección por cuarto).
   */
  /*
   * Preferencias de vista (se guardan en el navegador):
   *  - partidos contraídos: solo se ve la cabecera con el marcador;
   *  - paneles visibles: qué información se muestra en todos los partidos.
   */
  const PANELS = [
    ['win', 'Probabilidad de victoria'], ['proj', 'Proyección del total'], ['pp', 'Por cuarto y por mitad'],
    ['pace', 'Ritmo'], ['stats', 'Estadísticas en vivo'], ['chart', 'Gráfico en vivo'], ['calc', 'Calculadora de cuarto'],
    ['hcp', 'Hándicap'], ['eff', 'Eficiencia por equipo'], ['bd', 'Pts/min por periodo']
  ];
  const prefs = {
    read(key, fallback) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } },
    write(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* solo en memoria */ } }
  };
  const view = {
    collapsed: new Set(prefs.read('nba-collapsed', [])),
    panels: Object.assign(Object.fromEntries(PANELS.map(([k]) => [k, true])), prefs.read('nba-panels', {}))
  };
  const saveCollapsed = () => prefs.write('nba-collapsed', [...view.collapsed].slice(-200));
  const savePanels = () => prefs.write('nba-panels', view.panels);
  const allPanelsOn = () => PANELS.every(([k]) => view.panels[k]);

  function panel(area, html) {
    if (!view.panels[area]) return '';
    return html ? `<div class="panel p-${area}">${html}</div>` : '';
  }

  function cardHead(a, withLinescore) {
    const s = statusInfo(a);
    const rec = c => (c.records && c.records[0] ? c.records[0].summary : '');
    const id = esc(a.ev.id);
    const closed = view.collapsed.has(a.ev.id);
    const toggle = `<button class="btn btn-icon collapse-btn" type="button" data-collapse="${id}" aria-expanded="${!closed}" aria-controls="body-${id}"
      title="${closed ? 'Mostrar' : 'Ocultar'} la información del partido"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="transform: rotate(${closed ? -90 : 0}deg)"><path d="M6 9l6 6 6-6"/></svg></button>`;
    return `
        <div class="dash-head">
          ${toggle}
          <div class="teams">
            ${teamRow(a.away, rec(a.away), a.aPts, a, a.away.winner)}
            ${teamRow(a.home, rec(a.home), a.hPts, a, a.home.winner)}
          </div>
          <div class="game-status">
            <span class="status-badge ${s.cls}">${s.badge}</span>
            ${s.detail ? `<span class="status-detail">${s.detail}</span>` : ''}
          </div>
          ${withLinescore ? `<div class="head-ls">${linescoreTable(a)}</div>` : ''}
        </div>`;
  }

  function statsSection(a) {
    const p = a.projection;
    const z = a.paceZ;
    const run = a.scoreRun;
    if (!z && !p && !run) return '';

    const rows = [];

    // ── Z-score del ritmo ────────────────────────────────────────────────
    if (z) {
      const dir = z.z > 0 ? 'rápido' : 'lento';
      const sig = z.significant;
      const cls = sig ? (z.z > 0 ? 'pos' : 'neg') : '';
      rows.push(`
        <tr>
          <td class="stat-label">Z-score del ritmo</td>
          <td class="stat-value ${cls}">${num(z.z, 2)}</td>
          <td class="stat-detail">${signed(z.points - z.expected, 0)} pts frente a lo esperado (${num(z.expected, 0)}) · p = ${num(z.pValue, 3)} · partido ${dir}${sig ? ' <strong>⚠ fuera de lo habitual</strong>' : ''}</td>
        </tr>`);
    }

    // ── Incertidumbre de la proyección (rangos medidos) ──────────────────
    if (p && Number.isFinite(p.high)) {
      rows.push(`
        <tr>
          <td class="stat-label">Incertidumbre</td>
          <td class="stat-value">±${num(p.high - p.adjusted, 1)}</td>
          <td class="stat-detail">rango 68 %: ±${num(p.high - p.adjusted, 1)} · 90 %: ±${num(p.high90 - p.adjusted, 1)} pts (medidos en este minuto y con esta diferencia)</td>
        </tr>`);
    }

    // ── Racha activa ─────────────────────────────────────────────────────
    if (run && (run.awayRun > 0 || run.homeRun > 0)) {
      const runPts = Math.max(run.awayRun, run.homeRun);
      const runTeam = run.leader === 'away' ? esc(a.away.team.abbreviation)
        : run.leader === 'home' ? esc(a.home.team.abbreviation) : '–';
      const sigRun = run.significant;
      rows.push(`
        <tr>
          <td class="stat-label">Racha activa</td>
          <td class="stat-value ${sigRun ? 'pos' : ''}">${runTeam} ${runPts}-0</td>
          <td class="stat-detail">${mmss(run.durationSec)} · ${run.method === 'empirical' ? `se ve en el ${pct(run.pValue)} de los momentos` : `p = ${num(run.pValue, 3)}`}${sigRun ? ' <strong>⚠ racha poco habitual</strong>' : ''}</td>
        </tr>`);
    }

    const infoTxt = 'Z-score: cuántas desviaciones típicas se aparta lo anotado de lo esperado por la línea; con |z| ≥ 2 (≈5 % de los partidos) se marca como fuera de lo habitual. Es solo informativo: en los datos, un ritmo alto o bajo no anticipa lo que queda, así que no cambia la proyección. Incertidumbre: semiancho de los rangos, medido con los errores reales en este minuto y con esta diferencia en el marcador. Racha activa: puntos seguidos sin respuesta y en qué porcentaje de los momentos de un partido NBA hay una racha así o mayor (desde 9 pts, menos del 5 %).';
    return `
      <section class="block">
        <div class="block-title">Desglose estadístico${info(infoTxt)}</div>
        <div class="table-scroll">
          <table class="stat-table">
            <tbody>${rows.join('')}</tbody>
          </table>
        </div>
      </section>`;
  }

  function card(a, idx, summaryError) {
    const venue = a.comp.venue ? a.comp.venue.fullName + (a.comp.venue.address && a.comp.venue.address.city ? ', ' + a.comp.venue.address.city : '') : '';
    const note = a.comp.notes && a.comp.notes.length ? a.comp.notes[0].headline : '';
    const footer = venue || note ? `<footer class="card-footer"><span class="venue">${esc(venue)}</span>${note ? `<span class="series-note">${esc(note)}</span>` : ''}</footer>` : '';
    const st = a.clock.state;

    const closed = view.collapsed.has(a.ev.id);
    const bodyId = 'body-' + esc(a.ev.id);
    if (st === 'pre') {
      return `
      <article class="game-card compact scheduled ${closed ? 'collapsed' : ''}" style="animation-delay:${idx * 0.05}s">
        ${cardHead(a, false)}
        ${closed ? '' : `<div id="${bodyId}">
        ${view.panels.win ? winSection(a) : ''}
        ${preSection(a)}
        ${view.panels.pp ? periodProjSection(a) : ''}
        ${view.panels.hcp ? hcpSection(a) : ''}
        ${footer}</div>`}
      </article>`;
    }

    const live = st === 'in';
    const warn = summaryError ? '<p class="note warn">No se pudo cargar el box score: se muestran solo las métricas básicas.</p>' : '';
    return `
      <article class="game-card dash ${live ? 'live dash-live' : 'dash-final'} ${allPanelsOn() ? '' : 'dash-custom'} ${closed ? 'collapsed' : ''}" style="animation-delay:${idx * 0.05}s">
        ${cardHead(a, true)}
        ${closed ? '' : `<div id="${bodyId}">
        ${live && view.panels.win ? winSection(a) : ''}
        <div class="dash-grid">
          ${panel('proj', live ? projectionSection(a) : finalSection(a))}
          ${panel('pp', periodProjSection(a))}
          ${panel('pace', paceSection(a))}
          ${panel('stats', live ? statsSection(a) : '')}
          ${panel('chart', chartSection(a))}
          ${panel('calc', live ? calcSection(a) : '')}
          ${panel('hcp', live ? hcpSection(a) : '')}
          ${panel('eff', teamsSection(a))}
          ${panel('bd', breakdownSection(a))}
        </div>
        ${warn}
        ${footer}</div>`}
      </article>`;
  }

  // ── Carga ─────────────────────────────────────────────────────────────

  /*
   * Detalles de cada partido (jugada a jugada + box score, y línea en vivo),
   * con su propio ritmo. Medido el 23-oct-2026: el scoreboard es la fuente
   * más rápida; la jugada a jugada va 20–30 s por detrás y pesa ~300 KB.
   * Por eso el marcador se pide cada 5 s y los detalles en segundo plano:
   * la pantalla nunca espera por ellos (salvo la primera vez de cada partido).
   */
  const SUMMARY_TTL = 20000;   // jugada a jugada en vivo
  const ODDS_TTL = 60000;      // línea en vivo (ESPN la cachea ~2 min)
  const details = {};          // id → { summary, sumAt, final, odds, oddsAt, error, pending }

  function ensureDetails(ev) {
    const st = ev.status.type.state;
    if (st === 'pre') return null;
    const d = details[ev.id] || (details[ev.id] = {});
    if (d.pending) return d.pending;
    const now = Date.now();
    const needSum = !d.summary || (st === 'in' && now - d.sumAt > SUMMARY_TTL) || (st === 'post' && !d.final);
    const needOdds = st === 'in' && (!d.oddsAt || now - d.oddsAt > ODDS_TTL);
    if (!needSum && !needOdds) return null;
    d.pending = Promise.all([
      needSum ? API.summary(ev.id).then(s => {
        d.summary = s; d.sumAt = Date.now(); d.error = null;
        if (st === 'post') d.final = true;   // los partidos terminados ya no cambian
      }).catch(e => { d.error = e; d.sumAt = Date.now(); }) : null,
      needOdds ? API.odds(ev.id).then(o => { d.odds = M.parseCoreOdds(o); })
        .catch(() => {}).finally(() => { d.oddsAt = Date.now(); }) : null
    ]).finally(() => { d.pending = null; });
    return d.pending;
  }

  async function load(manual) {
    if (state.loading) return;
    state.loading = true;
    const btn = document.getElementById('refresh-btn');
    btn.classList.add('spinning');
    setStatus('Actualizando…');

    try {
      const sb = await API.scoreboard(state.fecha);
      const events = sb.events || [];
      const container = document.getElementById('games-container');
      const day = sb.day && sb.day.date ? new Date(sb.day.date + 'T12:00:00') : (state.fecha ? parseYmd(state.fecha) : new Date());
      const dateTxt = day.toLocaleDateString('es-EC', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
      document.getElementById('date-label').textContent = dateTxt.charAt(0).toUpperCase() + dateTxt.slice(1);
      if (!state.fecha) state.shownDay = ymd(day);


      // La animación de entrada solo en la primera carga (o al cambiar de día):
      // en las actualizaciones automáticas las tarjetas no deben parpadear.
      container.classList.toggle('no-anim', state.rendered);

      state.lastEvents = events;
      if (!events.length) {
        render(events);
      } else {
        // Detalles: solo se espera la primera vez de cada partido; después
        // se renuevan en segundo plano y la tarjeta se repinta al llegar.
        const first = [], background = [];
        events.forEach(ev => {
          const p = ensureDetails(ev);
          if (!p) return;
          (details[ev.id] && details[ev.id].summary ? background : first).push(p);
        });
        if (first.length) await Promise.all(first);
        render(events);
        if (background.length) {
          Promise.all(background).then(() => { if (!state.loading && state.lastEvents === events) render(events); });
        }
      }
      state.rendered = true;
      state.lastOk = Date.now();
      state.failures = 0;
      state.offline = false;
      schedule(M.refreshDelay(events, Date.now()));
    } catch (e) {
      state.failures++;
      // Si ya hay datos en pantalla, se conservan: mejor un dato de hace 30 s que un error.
      if (!state.rendered) {
        document.getElementById('games-container').innerHTML =
          `<div class="state-box error">Error al conectar con ESPN<small>${esc(e.message)}</small></div>`;
      }
      state.offline = true;
      // Reintentos cada vez más espaciados: 15 s, 30 s, 60 s… hasta 2 min
      schedule(Math.min(120000, 15000 * Math.pow(2, state.failures - 1)));
    } finally {
      state.loading = false;
      btn.classList.remove('spinning');
      tickStatus();
    }
  }

  // Pinta las tarjetas con el último scoreboard y los detalles en caché,
  // conservando el foco de la calculadora y las tablas de datos abiertas.
  const GROUP = { envivo: 'in', porjugar: 'pre', finalizados: 'post' };
  const TITLE = { envivo: 'En vivo', porjugar: 'Por jugar', finalizados: 'Finalizados' };

  function render(allEvents) {
    const container = document.getElementById('games-container');
    const by = st => allEvents.filter(e => e.status.type.state === st);
    if (!allEvents.length) {
      ['envivo', 'porjugar', 'finalizados'].forEach(k => { const el = document.getElementById('count-' + k); if (el) el.textContent = ''; });
      document.getElementById('games-title').textContent = 'Partidos';
      document.getElementById('games-sub').textContent = '';
      container.innerHTML = '<div class="state-box">No hay partidos en esta fecha</div>';
      return;
    }
    const counts = { envivo: by('in').length, porjugar: by('pre').length, finalizados: by('post').length };
    Object.keys(counts).forEach(k => {
      const el = document.getElementById('count-' + k);
      if (el) el.textContent = counts[k] ? '(' + counts[k] + ')' : '';
    });
    document.getElementById('tab-envivo').classList.toggle('has-live', counts.envivo > 0);

    // Pestaña automática hasta que el usuario elija una
    if (!state.userChose) {
      const auto = counts.envivo ? 'envivo' : counts.porjugar ? 'porjugar' : 'finalizados';
      if (state.filter !== auto) {
        state.filter = auto;
        if (window.NBATabs && document.getElementById('view-clasificacion').hidden && document.getElementById('view-rendimiento').hidden) window.NBATabs.select(auto);
      }
    }
    const filter = state.filter || 'envivo';
    const events = by(GROUP[filter]);
    document.getElementById('games-title').textContent = TITLE[filter];
    document.getElementById('games-sub').textContent = events.length ? `${events.length} ${events.length === 1 ? 'partido' : 'partidos'}` : '';
    container.classList.toggle('grid-compact', filter === 'porjugar');

    if (!events.length) {
      const next = by('pre').map(e => Date.parse(e.date)).filter(Number.isFinite).sort((x, y) => x - y)[0];
      const msg = {
        envivo: `No hay partidos en juego ahora.${next ? ' El próximo empieza a las ' + new Date(next).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' }) + '.' : ''}`,
        porjugar: 'No quedan partidos por jugar en esta fecha.',
        finalizados: 'Todavía no ha terminado ningún partido en esta fecha.'
      }[filter];
      const go = filter !== 'porjugar' && counts.porjugar ? '<button class="btn" type="button" data-goto="porjugar">Ver por jugar</button>'
        : filter !== 'envivo' && counts.envivo ? '<button class="btn" type="button" data-goto="envivo">Ver en vivo</button>'
        : filter !== 'finalizados' && counts.finalizados ? '<button class="btn" type="button" data-goto="finalizados">Ver finalizados</button>' : '';
      container.innerHTML = `<div class="state-box">${esc(msg)}${go ? '<div class="state-actions">' + go + '</div>' : ''}</div>`;
      return;
    }

    const analyses = events.map(ev => {
      const d = details[ev.id] || {};
      return (state.analyses[ev.id] = analyze(ev, d.summary || null, d.odds || null));
    });
    const active = document.activeElement;
    const focusId = active && active.id && (active.id.startsWith('calc-') || active.id.startsWith('hcp-')) ? active.id : null;
    const sel = focusId && active.selectionStart !== undefined ? [active.selectionStart, active.selectionEnd] : null;
    const openTables = Array.from(document.querySelectorAll('[data-chart] details[open]')).map(d => d.closest('[data-chart]').dataset.chart);
    container.innerHTML = analyses.map((a, i) => card(a, i, (details[events[i].id] || {}).error && !(details[events[i].id] || {}).summary)).join('');
    drawCharts();
    openTables.forEach(id => { const d = document.querySelector(`[data-chart="${CSS.escape(id)}"] details`); if (d) d.open = true; });
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) { el.focus(); if (sel && el.setSelectionRange) try { el.setSelectionRange(sel[0], sel[1]); } catch (e) { /* select */ } }
    }
  }

  // Barra: contraer/expandir todos y elegir paneles
  function renderTools() {
    const box = document.getElementById('view-tools');
    if (!box) return;
    const on = PANELS.filter(([k]) => view.panels[k]).length;
    box.innerHTML = `
      <button class="btn" type="button" data-tool="collapse-all">Contraer todos</button>
      <button class="btn" type="button" data-tool="expand-all">Expandir todos</button>
      <details class="panel-menu">
        <summary class="btn">Paneles <span class="tab-count">${on}/${PANELS.length}</span></summary>
        <div class="panel-menu-body" role="group" aria-label="Paneles visibles en todos los partidos">
          ${PANELS.map(([k, label]) => `<label><input type="checkbox" data-panel="${k}" ${view.panels[k] ? 'checked' : ''}> ${label}</label>`).join('')}
          <div class="panel-menu-actions">
            <button class="btn" type="button" data-tool="panels-all">Todos</button>
            <button class="btn" type="button" data-tool="panels-key">Solo lo clave</button>
          </div>
        </div>
      </details>`;
  }
  function rerender() { state.rendered = true; if (state.lastEvents) render(state.lastEvents); }
  document.getElementById('view-tools').addEventListener('click', e => {
    const t = e.target.closest('[data-tool]');
    if (!t) return;
    const visible = (state.lastEvents || []).map(ev => ev.id);
    if (t.dataset.tool === 'collapse-all') visible.forEach(id => view.collapsed.add(id));
    if (t.dataset.tool === 'expand-all') visible.forEach(id => view.collapsed.delete(id));
    if (t.dataset.tool === 'panels-all') PANELS.forEach(([k]) => { view.panels[k] = true; });
    // "Solo lo clave": probabilidad de victoria, proyección del total y por cuarto
    if (t.dataset.tool === 'panels-key') PANELS.forEach(([k]) => { view.panels[k] = ['win', 'proj', 'pp'].includes(k); });
    saveCollapsed(); savePanels();
    const open = t.closest('.panel-menu') ? true : false;
    renderTools(); rerender();
    if (open) document.querySelector('.panel-menu').open = true;
  });
  document.getElementById('view-tools').addEventListener('change', e => {
    const c = e.target.closest('[data-panel]');
    if (!c) return;
    view.panels[c.dataset.panel] = c.checked;
    savePanels();
    const count = document.querySelector('.panel-menu .tab-count');
    if (count) count.textContent = `${PANELS.filter(([k]) => view.panels[k]).length}/${PANELS.length}`;
    rerender();
  });
  renderTools();
  // El menú de paneles se cierra al hacer clic fuera o con Esc
  document.addEventListener('click', e => {
    const m = document.querySelector('.panel-menu[open]');
    if (m && !m.contains(e.target)) m.open = false;
  });
  document.addEventListener('keydown', e => {
    const m = document.querySelector('.panel-menu[open]');
    if (e.key === 'Escape' && m) { m.open = false; m.querySelector('summary').focus(); }
  });

  // Las pestañas (standings-view.js) cambian el filtro sin volver a pedir datos
  window.NBAGames = {
    setFilter(view, fromUser) {
      if (fromUser) state.userChose = true;
      if (view === null) { state.userChose = false; }
      if (view === state.filter && view !== null) return;
      state.filter = view;
      state.rendered = false;
      if (state.lastEvents) {
        document.getElementById('games-container').classList.remove('no-anim');
        render(state.lastEvents);
      }
    }
  };
  document.getElementById('games-container').addEventListener('click', e => {
    const col = e.target.closest('[data-collapse]');
    if (col) {
      const id = col.dataset.collapse;
      if (view.collapsed.has(id)) view.collapsed.delete(id); else view.collapsed.add(id);
      saveCollapsed();
      rerender();
      const again = document.querySelector(`[data-collapse="${CSS.escape(id)}"]`);
      if (again) again.focus();
      return;
    }
    const reg = e.target.closest('[data-register]');
    if (reg && window.NBASignals) {
      const id = reg.dataset.register, a = state.analyses[id], v = state.calc[id];
      if (!a || !a.qState || !v) return;
      const line = parseFloat(v.line), o1 = parseFloat(v.o1), o2 = parseFloat(v.o2);
      const r = M.quarterMarket(window.NBAQuarterDist, a.qState, { type: v.type, line });
      const [s1, s2] = calcSides(a, v.type, line);
      window.NBASignals.add({
        gameId: id, day: state.fecha || state.shownDay, matchup: a.away.team.abbreviation + '@' + a.home.team.abbreviation,
        quarter: a.qState.quarter, remSec: a.qState.remSec, inQuarter: a.qState.aPts + '-' + a.qState.hPts,
        type: v.type, line, o1, o2, s1, s2, pOver: r.pOver, pUnder: r.pUnder, pPush: r.pPush,
        ev1: M.expectedValue(r.pOver, r.pPush, o1), ev2: M.expectedValue(r.pUnder, r.pPush, o2)
      });
      const saved = document.getElementById('calc-saved-' + id);
      if (saved) saved.textContent = '✓ Registrada';
      return;
    }
    const b = e.target.closest('[data-goto]');
    if (b && window.NBATabs) { history.replaceState(null, '', '#' + b.dataset.goto); state.userChose = true; window.NBATabs.select(b.dataset.goto); }
  });

  // ── Actualización automática ──────────────────────────────────────────
  function schedule(delay) {
    clearTimeout(state.timer);
    state.delay = delay;
    state.nextAt = Date.now() + delay;
    state.timer = setTimeout(autoRefresh, delay);
    const fill = document.getElementById('countdown-fill');
    fill.style.animation = 'none';
    void fill.offsetHeight;
    fill.style.animation = `countdown ${delay / 1000}s linear forwards`;
  }
  // Con la pestaña oculta no se consulta; se recupera al volver.
  function autoRefresh() {
    if (document.hidden) { state.pendingWhileHidden = true; return; }
    load(false);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (state.pendingWhileHidden || Date.now() >= state.nextAt)) {
      state.pendingWhileHidden = false;
      load(false);
    }
  });
  window.addEventListener('online', () => load(false));

  // Texto de estado: cuándo se actualizó y cuándo será la próxima vez
  function setStatus(text) { document.getElementById('last-update').textContent = text; }
  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
  }
  function tickStatus() {
    if (state.loading) return;
    const now = Date.now();
    // Vigilante: si el temporizador se retrasó (el navegador los frena a veces,
    // visto en la prueba en tiempo real del 23-oct-2026), actualizar ya.
    if (state.nextAt && now - state.nextAt > 1500 && !document.hidden) { load(false); return; }
    const next = Math.max(0, state.nextAt - now);
    const auto = document.getElementById('auto-pill');
    const live = state.delay === M.REFRESH.live;
    auto.className = 'auto-pill' + (state.offline ? ' warn' : live ? ' live' : '');
    auto.querySelector('.auto-text').textContent = state.offline ? 'Sin conexión' : live ? 'En vivo · 5 s' : 'Auto';
    if (!state.lastOk) { setStatus(state.offline ? `Reintento en ${ago(next)}` : 'Cargando…'); return; }
    setStatus(state.offline
      ? `Datos de hace ${ago(now - state.lastOk)} · reintento en ${ago(next)}`
      : `Actualizado hace ${ago(now - state.lastOk)} · próxima en ${ago(next)}`);
  }
  setInterval(tickStatus, 1000);

  function changeDay(delta) {
    const base = parseYmd(state.fecha || state.shownDay || ymd(new Date()));
    base.setDate(base.getDate() + delta);
    state.fecha = ymd(base);
    state.rendered = false;
    state.userChose = false;
    load(true);
  }

  // ── Portada y "Cómo funciona" (con los datos de la calibración vigente) ──
  // Las cifras de error y cobertura son las medidas en la validación de la
  // temporada 2025-26 (ver README); los recuentos salen de js/calibration.js.
  function renderStatic() {
    const cal = M.CONFIG.calibrated;
    const qd = window.NBAQuarterDist;
    const games = cal ? cal.games.toLocaleString('es-EC') : '–';
    const stats = [
      [games, 'partidos de calibración'],
      ['±13.9', 'pts de error al descanso'],
      ['69.8 %', 'cobertura del rango 68 %'],
      [qd ? 'Q1–Q4' : '–', 'calculadora de cuarto']
    ];
    document.getElementById('hero-stats').innerHTML = stats
      .map(([v, l]) => `<div class="hero-stat"><strong>${esc(v)}</strong><span>${esc(l)}</span></div>`).join('');

    const cards = [
      ['Proyección del total', `Puntos actuales + lo que falta al ritmo de la <strong>línea O/U</strong>, más un ajuste por faltas y prórroga en los últimos minutos. En validación bajó el error al descanso de ±18.6 (ritmo lineal) a <strong>±13.9 puntos</strong>.`],
      ['Rangos y P(Over)', `Calculados con los errores reales, no con una curva teórica: el rango de 68 % cubrió el <strong>69.8 %</strong> de los finales y el de 90 %, el <strong>90.2 %</strong>.`],
      ['Calculadora de cuarto', `Usa lo que de verdad se anota en el tiempo que le queda al cuarto, ajustado por la línea y el spread. Lo predicho y lo ocurrido difieren <strong>≤1.3 puntos</strong> en 147.600 predicciones.`],
      ['Hándicap', `Probabilidad de cubrir cada línea alternativa del partido y su <strong>cuota justa</strong>, para compararla con la de la casa. Lo predicho y lo ocurrido difieren <strong>0.7 %</strong> de media en 1,18 millones de pares estado-línea.`],
      ['Gráfico en vivo', `Reconstruye la proyección minuto a minuto con la jugada a jugada de ESPN y la compara con la <strong>línea en vivo</strong> de la casa y la línea previa.`]
    ];
    document.getElementById('how-grid').innerHTML = cards
      .map(([t, p]) => `<article class="how-card"><h3>${esc(t)}</h3><p>${p}</p></article>`).join('') +
      (cal ? `<article class="how-card how-wide"><h3>Calibración</h3><p>Ajustado con <strong>${esc(games)} partidos</strong> de temporada regular${M.CONFIG.calibratedSeason ? ' ' + esc(M.CONFIG.calibratedSeason) : ''}, validado con partidos que el modelo no vio. Generado el ${esc(cal.generated)}.</p></article>` : '');
  }
  renderStatic();

  // Tema claro / oscuro (se recuerda en este navegador)
  const themeBtn = document.getElementById('theme-btn');
  const ICON_SUN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const ICON_MOON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  function applyThemeIcon() {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeBtn.innerHTML = dark ? ICON_SUN : ICON_MOON;
    themeBtn.title = dark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro';
  }
  themeBtn.addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
    try { localStorage.setItem('nba-theme', dark ? 'dark' : 'light'); } catch (e) { /* sin almacenamiento */ }
    applyThemeIcon();
  });
  applyThemeIcon();

  // Redibujar los gráficos al cambiar el ancho de la ventana
  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawCharts, 150); });

  document.getElementById('games-container').addEventListener('input', onCalcInput);
  document.getElementById('games-container').addEventListener('change', onCalcInput);
  document.getElementById('games-container').addEventListener('input', onHcpInput);
  // El botón sigue existiendo por si se quiere forzar, pero no hace falta.
  // En la pestaña de clasificación actualiza la tabla en vez de los partidos.
  document.getElementById('refresh-btn').addEventListener('click', () => {
    const standingsOpen = !document.getElementById('view-clasificacion').hidden;
    if (standingsOpen && window.NBAStandingsView) window.NBAStandingsView.load();
    else load(true);
  });
  document.getElementById('prev-day').addEventListener('click', () => changeDay(-1));
  document.getElementById('next-day').addEventListener('click', () => changeDay(1));
  document.getElementById('today').addEventListener('click', () => { state.fecha = null; state.rendered = false; load(true); });

  load(false);
})();
