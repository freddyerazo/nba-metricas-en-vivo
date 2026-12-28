/*
 * Pruebas de aceptación antes de publicar cambios en las métricas de probabilidad.
 * Usan partidos reales; las de datos se omiten si faltan los archivos.
 *
 *   node --test tests/production.test.js
 *
 *  1. Coherencia matemática (propiedades, 20 000 estados aleatorios + Φ exacta)
 *  2. Cobertura real de los rangos por tramo del partido (dos temporadas)
 *  3. Calibración de las probabilidades: P(Over), P(gana), P(cubre) y hándicap alternativo
 *  4. El modelo elegido frente a sus alternativas (bayesiano, lineal, línea en vivo, cuartos)
 *  5. Integración: archivos que carga la app, orden de carga y robustez en casos límite
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const M = require('../js/metrics.js');
const QD = require('../js/quarter-dist.js');

const ROOT = path.join(__dirname, '..');
const dataFile = f => path.join(ROOT, 'data', f);
const loadGames = f => !fs.existsSync(dataFile(f)) ? [] : fs.readFileSync(dataFile(f), 'utf8').split('\n').filter(Boolean).map(JSON.parse)
  .filter(g => g.seasonType === 2 && g.periods >= 4 && Number.isFinite(g.line) && g.line > 150)
  .filter(g => { const l = g.timeline[g.timeline.length - 1]; return Math.abs(l[1] - g.awayFinal) + Math.abs(l[2] - g.homeFinal) <= 2; });
const SEASONS = [
  ['2025-26 (desde 15-feb, fuera del ajuste original)', loadGames('games.jsonl').filter(g => g.date >= '2026-02-15')],
  ['2026-27', loadGames('games-2026-27.jsonl')]
].filter(([, g]) => g.length > 100);
const at = (g, t) => { let a = 0, h = 0; for (const [s, x, y] of g.timeline) { if (s > t) break; a = x; h = y; } return [a, h]; };
const pct = x => (100 * x).toFixed(1) + ' %';

// Generador pseudoaleatorio reproducible
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ── 1 ───────────────────────────────────────────────────────────────────────
test('1 · Coherencia matemática de todas las salidas de probabilidad', () => {
  // Φ frente a valores de referencia de alta precisión
  for (const [x, v] of [[0, 0.5], [1, 0.8413447461], [1.96, 0.9750021049], [-2.5, 0.0062096653], [3.2, 0.9993128621], [-0.6744897502, 0.25]]) {
    assert.ok(Math.abs(M.normCdf(x) - v) < 3e-7, `Φ(${x}) = ${M.normCdf(x)} ≠ ${v}`);
  }
  // Tabla de rangos: positiva, 90 % > 68 %, y sin saltos bruscos entre minutos
  const T = M.CONFIG.rangeTable;
  assert.ok(T && T.s68.length === 48 && T.s90.length === 48, 'falta rangeTable en js/calibration.js');
  for (let t = 0; t < 48; t++) for (let b = 0; b < T.buckets.length; b++) {
    assert.ok(T.s68[t][b] > 0 && T.s90[t][b] > T.s68[t][b] * 1.2, `tabla incoherente en t=${t} b=${b}`);
    if (t > 0) assert.ok(Math.abs(T.s68[t][b] - T.s68[t - 1][b]) < 2.5, `salto de s68 en t=${t}`);
  }
  // runTail: decreciente de 1 a ~0
  const R = M.CONFIG.runTail;
  assert.equal(R[0], 1);
  for (let k = 1; k < R.length; k++) assert.ok(R[k] <= R[k - 1] && R[k] > 0, `runTail no decreciente en k=${k}`);
  // marginQ80 de la probabilidad de victoria
  const W = require('../js/winprob-cal.js');
  assert.ok(Array.isArray(W.marginQ80) && W.marginQ80.length === 48 && W.marginQ80.every(v => v > 0));

  const rnd = rng(20261224);
  for (let i = 0; i < 20000; i++) {
    const elapsed = Math.floor(rnd() * 2880);
    const rem = 2880 - elapsed;
    const line = 200 + rnd() * 50;
    const pts = Math.round(line * elapsed / 2880 + (rnd() - 0.5) * 40);
    const margin = Math.round((rnd() - 0.5) * 40);
    const p = M.projectTotal({ points: Math.max(0, pts), elapsedSec: elapsed, remainingSec: rem, line, margin });
    for (const k of ['adjusted', 'low', 'high', 'low90', 'high90', 'pOver', 'sigmaOver']) assert.ok(Number.isFinite(p[k]), `${k} no finito`);
    assert.ok(p.low90 <= p.low && p.low <= p.adjusted && p.adjusted <= p.high && p.high <= p.high90, 'rangos desordenados');
    assert.ok(p.pOver >= 0 && p.pOver <= 1);
    // P(Over) decrece con la línea y coincide con probOver
    const l2 = line + 1 + rnd() * 10;
    assert.ok(M.probOver(p, l2) <= p.pOver + 1e-12, 'P(Over) no decrece con la línea');
    assert.ok(Math.abs(M.probOver(p, line) - p.pOver) < 1e-12, 'probOver ≠ pOver');
    // La proyección queda centrada: P(Over la propia proyección) = 50 %
    assert.ok(Math.abs(M.probOver(p, p.adjusted) - 0.5) < 1e-9);

    const spread = Math.round((rnd() - 0.5) * 30) / 2;
    const w = M.winProbability({ margin, remainingSec: rem, spread });
    const w2 = M.winProbability({ margin: margin + 3, remainingSec: rem, spread });
    assert.ok(Math.abs(w.pHome + w.pAway - 1) < 1e-12);
    assert.ok(w.lo <= w.mean && w.mean <= w.hi);
    assert.ok(w2.pHome >= w.pHome - 1e-12, 'P(gana) no crece con la ventaja');
    assert.ok(w2.pHomeCover >= w.pHomeCover - 1e-12, 'P(cubre) no crece con la ventaja');
  }
});

// ── 2 ───────────────────────────────────────────────────────────────────────
const BK = [[0, 1, 'previa'], [1, 12, 'Q1'], [12, 24, 'Q2'], [24, 36, 'Q3'], [36, 42, 'Q4 1ª mitad'], [42, 48, 'últimos 6 min']];
for (const [name, games] of SEASONS) {
  test(`2 · Cobertura real de los rangos por tramo · ${name}`, () => {
    const c = BK.map(() => ({ n: 0, in68: 0, in90: 0 }));
    const cm = BK.map(() => ({ n: 0, in80: 0 }));
    for (const g of games) {
      const final = g.awayFinal + g.homeFinal, fm = g.homeFinal - g.awayFinal;
      for (let m = 0; m <= 47; m++) {
        const [a, h] = at(g, m * 60);
        const p = M.projectTotal({ points: a + h, elapsedSec: m * 60, remainingSec: 2880 - m * 60, line: g.line, margin: a - h });
        const b = BK.findIndex(([lo, hi]) => m >= lo && m < hi);
        c[b].n++; if (final >= p.low && final <= p.high) c[b].in68++; if (final >= p.low90 && final <= p.high90) c[b].in90++;
        if (Number.isFinite(g.spread)) {
          const w = M.winProbability({ margin: h - a, remainingSec: 2880 - m * 60, spread: g.spread });
          cm[b].n++; if (fm >= w.lo && fm <= w.hi) cm[b].in80++;
        }
      }
    }
    const rows = [];
    BK.forEach(([, , lab], i) => {
      const r68 = c[i].in68 / c[i].n, r90 = c[i].in90 / c[i].n, r80 = cm[i].in80 / cm[i].n;
      rows.push(`${lab}: 68→${pct(r68)} 90→${pct(r90)} margen80→${pct(r80)}`);
      assert.ok(r68 >= 0.64 && r68 <= 0.735, `${lab}: rango 68 % cubre ${pct(r68)}`);
      assert.ok(r90 >= 0.86 && r90 <= 0.94, `${lab}: rango 90 % cubre ${pct(r90)}`);
      assert.ok(r80 >= 0.75 && r80 <= 0.86, `${lab}: margen 80 % cubre ${pct(r80)}`);
    });
    const all68 = c.reduce((s, x) => s + x.in68, 0) / c.reduce((s, x) => s + x.n, 0);
    const all90 = c.reduce((s, x) => s + x.in90, 0) / c.reduce((s, x) => s + x.n, 0);
    assert.ok(Math.abs(all68 - 0.683) < 0.025, `68 % global ${pct(all68)}`);
    assert.ok(Math.abs(all90 - 0.90) < 0.02, `90 % global ${pct(all90)}`);
    console.log(`   [2] ${name}: ${rows.join(' · ')} · global ${pct(all68)} / ${pct(all90)}`);
  });
}

// ── 3 ───────────────────────────────────────────────────────────────────────
// Error de calibración esperado (ECE): media ponderada de |predicho − ocurrido| en 10 tramos
function ece(pairs) {
  const B = Array.from({ length: 10 }, () => ({ n: 0, p: 0, y: 0 }));
  for (const [p, y] of pairs) { const b = B[Math.min(9, Math.floor(p * 10))]; b.n++; b.p += p; b.y += y; }
  // b.p y b.y son sumas: |Σp − Σy| = n·|media predicha − frecuencia|
  return B.reduce((s, b) => s + Math.abs(b.p - b.y), 0) / pairs.length;
}
const brier = pairs => pairs.reduce((s, [p, y]) => s + (p - y) ** 2, 0) / pairs.length;
for (const [name, games] of SEASONS) {
  test(`3 · Calibración de P(Over), P(gana) y P(cubre) · ${name}`, () => {
    const over = [], win = [], winNoSpread = [], cover = [];
    for (const g of games) {
      const final = g.awayFinal + g.homeFinal, fm = g.homeFinal - g.awayFinal;
      for (let m = 1; m <= 47; m += 2) {
        const [a, h] = at(g, m * 60), rem = 2880 - m * 60;
        if (final !== g.line) over.push([M.projectTotal({ points: a + h, elapsedSec: m * 60, remainingSec: rem, line: g.line, margin: a - h }).pOver, final > g.line ? 1 : 0]);
        if (!Number.isFinite(g.spread)) continue;
        const w = M.winProbability({ margin: h - a, remainingSec: rem, spread: g.spread });
        win.push([w.pHome, fm > 0 ? 1 : 0]);
        winNoSpread.push([M.winProbability({ margin: h - a, remainingSec: rem, spread: null }).pHome, fm > 0 ? 1 : 0]);
        if (fm + g.spread !== 0) cover.push([w.pHomeCover, fm + g.spread > 0 ? 1 : 0]);
      }
    }
    const eO = ece(over), eW = ece(win), eC = ece(cover);
    // Cubrir el spread es ≈ 50/50 a largo plazo, pero en un tramo de temporada el
    // local puede cubrir el 46 % o el 55 % (pasó en 2026-27 y en 2025-26 desde
    // febrero) y eso no es predecible. Si la tasa del tramo se aparta más de
    // 3 puntos del 50 %, se admite hasta un 6 % de error; si no, el 4 %.
    const pre = cover.length ? cover.filter((_, i) => i % 24 === 0) : [];   // una muestra por partido (minuto 1)
    const coverRate = pre.reduce((s, [, y]) => s + y, 0) / pre.length;
    const coverLimit = Math.abs(coverRate - 0.5) > 0.03 ? 0.06 : 0.04;
    console.log(`   [3] ${name}: P(Over) ECE ${pct(eO)} Brier ${brier(over).toFixed(4)} · P(gana) ECE ${pct(eW)} Brier ${brier(win).toFixed(4)} (sin spread ${brier(winNoSpread).toFixed(4)}) · P(cubre) ECE ${pct(eC)} Brier ${brier(cover).toFixed(4)} (el local cubrió el ${pct(coverRate)}; límite ${pct(coverLimit)})`);
    assert.ok(eO < 0.03, `P(Over) descalibrada: ECE ${pct(eO)}`);
    assert.ok(eW < 0.05, `P(gana) descalibrada: ECE ${pct(eW)}`);
    assert.ok(eC < coverLimit, `P(cubre) descalibrada: ECE ${pct(eC)}`);
    assert.ok(brier(over) < 0.25 && brier(win) < brier(winNoSpread) && brier(cover) < 0.25);
  });

  // Panel de hándicap: escalera de líneas .5 alrededor del margen proyectado (±16)
  // y líneas a ±1–12 del spread previo. Calibración global y lejos del spread.
  test(`3b · Calibración del hándicap (líneas alternativas) · ${name}`, () => {
    const all = [], far = [];
    for (const g of games) {
      if (!Number.isFinite(g.spread)) continue;
      const fm = g.homeFinal - g.awayFinal;
      for (let m = 0; m <= 47; m += 3) {
        const [a, h] = at(g, m * 60);
        const w = M.winProbability({ margin: h - a, remainingSec: 2880 - m * 60, spread: g.spread });
        const lines = new Set();
        for (let o = -16; o <= 15; o++) lines.add(-(Math.round(w.mean) + o + 0.5));
        for (let k = -12; k <= 12; k++) lines.add(g.spread + k);
        for (const line of lines) {
          const r = M.handicapProb(w, line);
          if (fm + line === 0) continue;   // devolución
          const pair = [r.pHome / (1 - r.pPush), fm + line > 0 ? 1 : 0];
          all.push(pair);
          if (Math.abs(line - g.spread) >= 8) far.push(pair);
        }
      }
    }
    const eA = ece(all), eF = ece(far);
    console.log(`   [3b] ${name}: hándicap ECE ${pct(eA)} (${all.length} pares) · a ≥8 pts del spread ${pct(eF)}`);
    assert.ok(eA < 0.025, `hándicap descalibrado: ECE ${pct(eA)}`);
    assert.ok(eF < 0.03, `hándicap lejos del spread descalibrado: ECE ${pct(eF)}`);
  });
}

// ── 4 ───────────────────────────────────────────────────────────────────────
test('4 · El modelo publicado gana a sus alternativas', () => {
  const report = [];
  for (const [name, games] of SEASONS) {
    let n = 0, sDef = 0, sBay = 0, sLin = 0;
    const q = { n: 0, in: 0 }, half = { lin: 0, cal: 0, n: 0 };
    for (const g of games) {
      const final = g.awayFinal + g.homeFinal;
      for (let m = 3; m <= 45; m += 3) {
        const [a, h] = at(g, m * 60), o = { points: a + h, elapsedSec: m * 60, remainingSec: 2880 - m * 60, line: g.line, margin: a - h };
        const d = M.projectTotal(o), b = M.projectTotal(Object.assign({ bayesian: true }, o));
        sDef += (final - d.adjusted) ** 2; sBay += (final - b.adjusted) ** 2; sLin += (final - d.linear) ** 2; n++;
      }
      // Cuartos antes del partido y mitad con un cuarto jugado
      const qa = [0, 1, 2, 3].map(i => { const [a0, h0] = at(g, i * 720), [a1, h1] = at(g, (i + 1) * 720); return [a1 - a0, h1 - h0]; });
      const pre = M.periodProjections(QD, { clock: { state: 'pre', period: 0 }, awayLs: [], homeLs: [], line: g.line, spread: g.spread });
      pre.quarters.forEach((p, i) => { const act = qa[i][0] + qa[i][1]; q.n++; if (act >= p.total.lo && act <= p.total.hi) q.in++; });
      const pp = M.periodProjections(QD, { clock: { state: 'in', period: 1, inBreak: true, periodElapsedSec: 720 }, awayLs: [qa[0][0]], homeLs: [qa[0][1]], line: g.line, spread: g.spread });
      const actH1 = qa[0][0] + qa[0][1] + qa[1][0] + qa[1][1];
      half.lin += Math.abs(actH1 - 2 * (qa[0][0] + qa[0][1])); half.cal += Math.abs(actH1 - pp.halves[0].total.mean); half.n++;
    }
    const rD = Math.sqrt(sDef / n), rB = Math.sqrt(sBay / n), rL = Math.sqrt(sLin / n);
    report.push(`${name}: RMSE publicado ${rD.toFixed(2)} · bayesiano ${rB.toFixed(2)} · lineal ${rL.toFixed(2)} · cuartos 80 % ${pct(q.in / q.n)} · H1 tras Q1: calibrada ${(half.cal / half.n).toFixed(1)} vs ritmo×2 ${(half.lin / half.n).toFixed(1)}`);
    assert.ok(rD < rB, `${name}: el bayesiano (${rB}) no debería ganar al publicado (${rD})`);
    assert.ok(rD < rL * 0.7);
    assert.ok(q.in / q.n > 0.76 && q.in / q.n < 0.85, `${name}: cuartos ${pct(q.in / q.n)}`);
    assert.ok(half.cal < half.lin * 0.85);
  }
  // Línea en vivo grabada: el modelo publicado no debe ser peor (con margen de 0.3 pts)
  if (fs.existsSync(dataFile('live_snapshots.jsonl')) && fs.existsSync(dataFile('performance.js'))) {
    const ctx = { window: {} }; vm.runInNewContext(fs.readFileSync(dataFile('performance.js'), 'utf8'), ctx);
    const finals = new Map(ctx.window.NBAPerformance.games.map(g => [g.id, g.final]));
    let n = 0, sM = 0, sL = 0;
    for (const l of fs.readFileSync(dataFile('live_snapshots.jsonl'), 'utf8').split('\n')) {
      if (!l.trim()) continue;
      const r = JSON.parse(l);
      if (r.type !== 'snap' || !finals.has(r.id) || !Number.isFinite(r.liveLine) || !Number.isFinite(r.preLine)) continue;
      const p = M.projectTotal({ points: r.aPts + r.hPts, elapsedSec: r.elapsedSec, remainingSec: r.remainingSec, line: r.preLine, margin: r.aPts - r.hPts });
      const f = finals.get(r.id); sM += (f - p.adjusted) ** 2; sL += (f - r.liveLine) ** 2; n++;
    }
    if (n > 1000) {
      report.push(`línea en vivo (${n} instantáneas): publicado ${Math.sqrt(sM / n).toFixed(2)} vs DraftKings ${Math.sqrt(sL / n).toFixed(2)}`);
      assert.ok(Math.sqrt(sM / n) <= Math.sqrt(sL / n) + 0.3);
    }
  }
  console.log('   [4] ' + report.join('\n   [4] '));
});

// ── 5 ───────────────────────────────────────────────────────────────────────
test('5 · Integración con la app y casos límite', () => {
  // La página carga las calibraciones antes que metrics.js (las lee al cargar)
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const order = ['js/calibration.js', 'js/quarter-dist.js', 'js/winprob-cal.js', 'js/metrics.js', 'js/app.js'].map(s => html.indexOf(`src="${s}"`));
  assert.ok(order.every(i => i > 0) && order.every((v, i) => i === 0 || v > order[i - 1]), 'orden de <script> incorrecto en index.html');

  // En el navegador, metrics.js toma las calibraciones de window (no de require)
  const ctx = { window: {} }; ctx.window.window = ctx.window;
  for (const f of ['js/calibration.js', 'js/quarter-dist.js', 'js/winprob-cal.js', 'js/metrics.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), Object.assign(ctx.window, { module: undefined, require: undefined }));
  }
  const BM = ctx.window.NBAMetrics;
  assert.ok(BM && BM.CONFIG.rangeTable && BM.CONFIG.runTail && BM.CONFIG.paceSigma, 'en el navegador no se cargan las tablas nuevas');
  const o = { points: 118, elapsedSec: 1800, remainingSec: 1080, line: 228.5, margin: -6 };
  assert.deepEqual(JSON.parse(JSON.stringify(BM.projectTotal(o))), JSON.parse(JSON.stringify(M.projectTotal(o))), 'navegador y Node dan resultados distintos');

  // app.js usa el modelo validado (sin modo bayesiano ni σ condicional) y la referencia de cuartos
  const app = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
  assert.ok(!/bayesian:\s*true/.test(app) && !/conditionalSigma:\s*true/.test(app), 'app.js sigue usando el modo bayesiano');
  assert.ok(/NBAQuarterDist\.leagueAvgTotal/.test(app));
  new vm.Script(app); // sintaxis válida

  // Casos límite: sin línea, prórrogas, reloj a 0, palizas, marcador a 0
  const cases = [
    { points: 0, elapsedSec: 0, remainingSec: 2880 },                                  // antes del partido sin línea
    { points: 214, elapsedSec: 2880, remainingSec: 300, line: 221.5, margin: 0 },      // empieza la prórroga
    { points: 236, elapsedSec: 3300, remainingSec: 0.0, line: 221.5, margin: 0 },      // fin de la 2ª prórroga empatados
    { points: 250, elapsedSec: 2879, remainingSec: 1, line: 210.5, margin: 38 },       // paliza, último segundo
    { points: 0, elapsedSec: 300, remainingSec: 2580, line: 230.5, margin: 0 }         // 0–0 a los 5 min
  ];
  for (const c of cases) {
    const p = M.projectTotal(c);
    assert.ok(Number.isFinite(p.adjusted) && Number.isFinite(p.low90) && Number.isFinite(p.high90), JSON.stringify(c));
    if (Number.isFinite(c.line)) assert.ok(p.pOver >= 0 && p.pOver <= 1);
    const w = M.winProbability({ margin: c.margin || 0, remainingSec: c.remainingSec, spread: -4.5 });
    assert.ok([w.pHome, w.lo, w.hi, w.pHomeCover].every(Number.isFinite), 'winProbability no finita: ' + JSON.stringify(c));
    assert.ok(M.handicapLadder(w, 6).every(r => [r.pHome, r.pAway, r.pPush].every(Number.isFinite)), 'hándicap no finito: ' + JSON.stringify(c));
  }
  const tie = M.winProbability({ margin: 0, remainingSec: 0, spread: -4.5 });
  assert.ok(Math.abs(tie.pHome - 0.5) < 1e-9 && tie.hi - tie.lo > 5, 'empate a 0:00: falta la incertidumbre de la prórroga');

  // Racha y z-score con datos reales: nada no finito en una temporada entera
  for (const [, games] of SEASONS.slice(-1)) {
    for (const g of games.slice(0, 120)) {
      for (let m = 1; m <= 47; m++) {
        const [a, h] = at(g, m * 60);
        const z = M.paceZScore({ elapsedSec: m * 60, points: a + h, line: g.line });
        assert.ok(Number.isFinite(z.z) && z.pValue >= 0 && z.pValue <= 1);
      }
      const r = M.currentRun([[0, 0, 0]].concat(g.timeline));
      assert.ok(r.awayRun >= 0 && r.homeRun >= 0 && r.durationSec > 0);
    }
  }
});
