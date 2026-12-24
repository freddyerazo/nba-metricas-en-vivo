/*
 * Calibra el modelo de proyección con partidos reales (data/games.jsonl).
 *
 * Para cada partido se "rebobina" el marcador a distintos minutos, se calcula
 * la proyección como si fuera en vivo y se compara con el total final real
 * (prórrogas incluidas, que es como se liquidan los totales).
 *
 * Ajuste con la primera parte de la temporada (train) y validación con el
 * resto (test), para no medir el error sobre los mismos datos ajustados.
 *
 *   node tools/calibrate.js            → informe
 *   node tools/calibrate.js --write    → además genera js/calibration.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../js/metrics.js');

const ROOT = path.join(__dirname, '..');
const SPLIT_DATE = process.env.SPLIT || '2026-02-15';
const CHECKPOINTS = [3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 44, 45, 46, 47];
const MARGIN_BUCKETS = [[0, 3], [4, 6], [7, 10], [11, 99]];
const ENDGAME_FROM = 42; // minuto a partir del cual se mide el efecto de faltas/prórroga

// ── Datos ───────────────────────────────────────────────────────────────

// 2025-26 (games.jsonl) y, si existe, la temporada actual (games-2026-27.jsonl,
// con: node tools/collect.js 2026-10-20 <hoy> --out data/games-2026-27.jsonl).
// Ajuste con 2025-26 antes de SPLIT; validación con el resto y con 2026-27.
const DATA_FILES = ['games.jsonl', 'games-2026-27.jsonl'].map(f => path.join(ROOT, 'data', f)).filter(f => fs.existsSync(f));
const games = DATA_FILES.flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(JSON.parse))
  .filter(g => Number.isFinite(g.line) && g.line > 150 && g.periods >= 4)
  // Descarta partidos con huecos en la jugada a jugada de ESPN
  .filter(g => {
    const last = g.timeline[g.timeline.length - 1];
    return Math.abs(last[1] - g.awayFinal) + Math.abs(last[2] - g.homeFinal) <= 2;
  });

function scoreAt(g, sec) {
  let a = 0, h = 0;
  for (const [t, as, hs] of g.timeline) {
    if (t > sec) break;
    a = as; h = hs;
  }
  return { pts: a + h, margin: Math.abs(a - h) };
}

// Una muestra por partido y minuto de control.
function samples(set) {
  const out = [];
  for (const g of set) {
    const final = g.awayFinal + g.homeFinal;
    for (const t of CHECKPOINTS) {
      const s = scoreAt(g, t * 60);
      out.push({ g, t, rem: 48 - t, pts: s.pts, margin: s.margin, final, line: g.line, live: s.pts / t, prior: g.line / 48 });
    }
  }
  return out;
}

const NEW_SEASON = '2026-07-01';   // partidos desde esta fecha = temporada 2026-27
const regular = games.filter(g => g.seasonType === 2);
const playoffs = games.filter(g => g.seasonType === 3);
const trainGames = regular.filter(g => g.date < SPLIT_DATE);
const testGames = regular.filter(g => g.date >= SPLIT_DATE && g.date < NEW_SEASON);
const newGames = regular.filter(g => g.date >= NEW_SEASON);
const train = samples(trainGames);
const test = samples(testGames);
const testNew = samples(newGames);
const testPO = samples(playoffs);

// Una muestra por partido y minuto (0–47), para las tablas de rangos.
function minuteSamples(set) {
  const out = [];
  for (const g of set) {
    const final = g.awayFinal + g.homeFinal;
    for (let t = 0; t <= 47; t++) {
      const s = scoreAt(g, t * 60);
      out.push({ g, t, rem: 48 - t, pts: s.pts, margin: s.margin, final, line: g.line, live: t ? s.pts / t : 0, prior: g.line / 48 });
    }
  }
  return out;
}

// ── Modelos ─────────────────────────────────────────────────────────────

const linear = s => s.pts + s.live * s.rem;
const lineOnly = s => s.pts + s.prior * s.rem;
const blendK = K => s => {
  const w = s.t / (s.t + K);
  return s.pts + s.rem * (w * s.live + (1 - w) * s.prior);
};

function stats(rows, model) {
  let n = 0, se = 0, ae = 0, bias = 0;
  for (const s of rows) {
    const e = s.final - model(s);
    n++; se += e * e; ae += Math.abs(e); bias += e;
  }
  return { n, rmse: Math.sqrt(se / n), mae: ae / n, bias: bias / n };
}

const byT = (rows, t) => rows.filter(s => s.t === t);

// Peso óptimo del ritmo en vivo en cada minuto (mínimos cuadrados, forma cerrada):
// final − pts − rem·prior = w · rem · (live − prior)
function optimalWeight(rows) {
  let xy = 0, xx = 0;
  for (const s of rows) {
    const x = s.rem * (s.live - s.prior);
    const y = s.final - s.pts - s.rem * s.prior;
    xy += x * y; xx += x * x;
  }
  return xx > 0 ? xy / xx : 0;
}

// K que minimiza el RMSE global en train. K = Infinity equivale a no usar el
// ritmo en vivo (todo el tiempo restante al ritmo de la línea).
function fitK(rows) {
  let best = { K: 0, rmse: Infinity };
  const grid = [];
  for (let K = 0; K <= 120; K += 0.5) grid.push(K);
  grid.push(150, 200, 300, 500, 1000, 2000, Infinity);
  for (const K of grid) {
    const r = stats(rows, blendK(K)).rmse;
    if (r < best.rmse) best = { K, rmse: r };
  }
  return best.K;
}

// Ajuste final (faltas intencionales + prórroga): residuo medio por minuto y
// diferencia en el marcador, desde ENDGAME_FROM. Mismo formato que usa
// M.endgameAdjust en la app. `counts` solo sirve para el informe.
function fitEndgame(rows, model) {
  const byMinute = {}, counts = {};
  for (const t of CHECKPOINTS.filter(t => t >= ENDGAME_FROM)) {
    const cells = MARGIN_BUCKETS.map(([lo, hi]) => {
      const cell = rows.filter(s => s.t === t && s.margin >= lo && s.margin <= hi);
      const n = cell.length;
      const mean = n ? cell.reduce((a, s) => a + (s.final - model(s)), 0) / n : 0;
      // Encogimiento hacia 0 para celdas con pocos partidos
      return { n, adj: mean * n / (n + 30) };
    });
    byMinute[t] = cells.map(c => +c.adj.toFixed(2));
    counts[t] = cells.map(c => c.n);
  }
  return { marginBuckets: MARGIN_BUCKETS, byMinute, counts };
}

const endgameAdj = (eg, t, margin) => M.endgameAdjust(eg, 48 - t, margin);

// σ(rem) = √(a²·rem/48 + b²): regresión de la varianza del residuo sobre rem/48.
function fitSigma(rows, model) {
  const pts = CHECKPOINTS.map(t => {
    const r = byT(rows, t);
    const v = r.reduce((a, s) => a + (s.final - model(s)) ** 2, 0) / r.length;
    return { x: (48 - t) / 48, v };
  });
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const mv = pts.reduce((a, p) => a + p.v, 0) / n;
  const slope = pts.reduce((a, p) => a + (p.x - mx) * (p.v - mv), 0) / pts.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  const icept = mv - slope * mx;
  return { a: Math.sqrt(Math.max(0, slope)), b: Math.sqrt(Math.max(0, icept)) };
}

const sigmaOf = (sg, rem) => M.sigmaFor(sg, rem);

function coverage(rows, model, sg, z) {
  const inside = rows.filter(s => Math.abs(s.final - model(s)) <= z * sigmaOf(sg, s.rem)).length;
  return inside / rows.length;
}

// Multiplicador de σ que cubre exactamente la fracción q de los errores en
// train (los errores tienen colas más largas que una normal).
function intervalScale(rows, model, sg, q) {
  const r = rows.map(s => Math.abs(s.final - model(s)) / sigmaOf(sg, s.rem)).sort((a, b) => a - b);
  return r[Math.floor(q * (r.length - 1))];
}

// Probabilidad de Over con una normal(proyección, σ). Se evalúa con Brier y
// con una tabla de fiabilidad (predicho vs. ocurrido). Los push se excluyen.
const normCdf = M.normCdf;
const pOver = (s, model, sg, scale) => 1 - normCdf((s.line - model(s)) / ((scale || 1) * sigmaOf(sg, s.rem)));

function overReport(rows, model, sg, scale) {
  const rs = rows.filter(s => s.final !== s.line);
  let brier = 0;
  const buckets = Array.from({ length: 10 }, () => ({ n: 0, p: 0, hit: 0 }));
  for (const s of rs) {
    const p = pOver(s, model, sg, scale);
    const y = s.final > s.line ? 1 : 0;
    brier += (p - y) ** 2;
    const b = buckets[Math.min(9, Math.floor(p * 10))];
    b.n++; b.p += p; b.hit += y;
  }
  return { brier: brier / rs.length, buckets };
}

// Escala de σ que minimiza el Brier de P(Over) en train.
function fitOverScale(rows, model, sg) {
  let best = { sc: 1, b: Infinity };
  for (let sc = 0.5; sc <= 1.3001; sc += 0.01) {
    const b = overReport(rows, model, sg, sc).brier;
    if (b < best.b) best = { sc, b };
  }
  return Math.round(best.sc * 100) / 100;
}

// ── Rangos medidos por minuto y diferencia (rangeTable) ─────────────────
// Cuantiles 68.3 % y 90 % de |error| en cada minuto y tramo de |diferencia|.
// Las celdas con pocos partidos se encogen hacia el cuantil del minuto
// (peso n/(n+200)) y se suavizan entre minutos vecinos (±2 min; ±1 desde el 42,
// donde el error cambia deprisa). El minuto 0 (antes del partido) no se suaviza.
const quantile = (arr, q) => { const a = arr.slice().sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(q * (a.length - 1)))] : NaN; };
function fitRangeTable(rows, model) {
  const raw = { s68: [], s90: [] };
  for (let t = 0; t <= 47; t++) {
    const r = rows.filter(s => s.t === t);
    const errs = r.map(s => Math.abs(s.final - model(s)));
    const pooled = { s68: quantile(errs, 0.683), s90: quantile(errs, 0.90) };
    for (const k of ['s68', 's90']) {
      raw[k].push(MARGIN_BUCKETS.map(([lo, hi]) => {
        const e = r.filter(s => s.margin >= lo && s.margin <= hi).map(s => Math.abs(s.final - model(s)));
        const n = e.length, q = n ? quantile(e, k === 's68' ? 0.683 : 0.90) : pooled[k];
        return (n * q + 200 * pooled[k]) / (n + 200);
      }));
    }
  }
  const smooth = arr => arr.map((row, t) => row.map((_, b) => {
    if (t === 0) return +arr[0][b].toFixed(2);
    const w = t >= 42 ? 1 : 2;
    const vals = [];
    for (let u = Math.max(1, t - w); u <= Math.min(47, t + w); u++) vals.push(arr[u][b]);
    return +(vals.reduce((a, v) => a + v, 0) / vals.length).toFixed(2);
  }));
  const table = { buckets: MARGIN_BUCKETS, s68: smooth(raw.s68), s90: smooth(raw.s90), over: 1 };
  // Escala de σ (= s68·escala) para P(Over) que minimiza el Brier
  let best = { sc: 1, b: Infinity };
  for (let sc = 0.8; sc <= 1.3001; sc += 0.01) {
    let b = 0, n = 0;
    for (const s of rows) {
      if (s.final === s.line) continue;
      const r = M.rangeAt(Object.assign({}, table, { over: sc }), s.rem, s.margin);
      const p = 1 - normCdf((s.line - model(s)) / r.sOver);
      b += (p - (s.final > s.line ? 1 : 0)) ** 2; n++;
    }
    if (b / n < best.b) best = { sc, b: b / n };
  }
  table.over = Math.round(best.sc * 100) / 100;
  return table;
}

// Distribución de la racha en curso (puntos sin respuesta) en un momento
// cualquiera del partido, cada 30 s del minuto 2 al 48: runTail[k] = P(racha ≥ k).
function fitRunTail(set) {
  const counts = [];
  let n = 0;
  for (const g of set) {
    const ev = [[0, 0, 0]].concat(g.timeline);
    let j = 0;
    for (let t = 120; t <= 2880; t += 30) {
      while (j < ev.length - 1 && ev[j + 1][0] <= t) j++;
      const k = j >= 1 ? (r => Math.max(r.awayRun, r.homeRun))(M.currentRun(ev.slice(0, j + 1))) : 0;
      counts[k] = (counts[k] || 0) + 1; n++;
    }
  }
  const tail = [];
  let acc = n;
  for (let k = 0; k < counts.length; k++) { tail.push(+(acc / n).toFixed(5)); acc -= counts[k] || 0; }
  tail.push(+Math.max(acc / n, 1e-5).toFixed(5));
  return tail;
}

// σ de los puntos anotados en t minutos frente a lo esperado por la línea:
// var = c²·x + d²·x² (x = t/48), mínimos cuadrados sin término independiente.
function fitPaceSigma(set) {
  const pts = [];
  for (let t = 3; t <= 45; t += 3) {
    const x = t / 48;
    const e = set.map(g => { const s = scoreAt(g, t * 60); return s.pts - g.line * x; });
    pts.push({ x, v: e.reduce((a, v) => a + v * v, 0) / e.length });
  }
  let s11 = 0, s12 = 0, s22 = 0, r1 = 0, r2 = 0;
  for (const { x, v } of pts) { const u = x, w = x * x; s11 += u * u; s12 += u * w; s22 += w * w; r1 += u * v; r2 += w * v; }
  const det = s11 * s22 - s12 * s12;
  const c2 = (r1 * s22 - r2 * s12) / det, d2 = (s11 * r2 - s12 * r1) / det;
  return { c: +Math.sqrt(Math.max(0, c2)).toFixed(2), d: +Math.sqrt(Math.max(0, d2)).toFixed(2) };
}

// ── Informe ─────────────────────────────────────────────────────────────

const f1 = v => v.toFixed(1).padStart(6);
const pct = v => (v * 100).toFixed(1).padStart(5) + '%';

console.log(`Partidos con línea: ${games.length} (regular ${regular.length}, playoffs ${playoffs.length})`);
console.log(`Train: temporada regular antes de ${SPLIT_DATE} · Test: desde esa fecha\n`);

const leagueAvg = regular.filter(g => g.date < SPLIT_DATE).reduce((a, g) => a + g.awayFinal + g.homeFinal, 0) /
  regular.filter(g => g.date < SPLIT_DATE).length;
const lineAvg = regular.filter(g => g.date < SPLIT_DATE).reduce((a, g) => a + g.line, 0) /
  regular.filter(g => g.date < SPLIT_DATE).length;
console.log(`Total medio (train): ${leagueAvg.toFixed(1)} · Línea media: ${lineAvg.toFixed(1)}\n`);

const K = fitK(train);
const base = blendK(K);
const endgame = fitEndgame(train, base);
const full = s => base(s) + endgameAdj(endgame, s.t, s.margin);
const sigma = fitSigma(train, full);
const q68 = intervalScale(train, full, sigma, 0.683);
const q90 = intervalScale(train, full, sigma, 0.90);
const overScale = fitOverScale(train, full, sigma);
const current = blendK(12);

console.log(`K ajustado: ${K} (actual 12)${K === Infinity ? ' → el ritmo en vivo no aporta: lo que falta se proyecta al ritmo de la línea' : ''}`);
console.log(`Rango 68 % = ±${q68.toFixed(2)}σ · rango 90 % = ±${q90.toFixed(2)}σ (una normal daría 1.00 y 1.64)`);
console.log(`σ(rem) = √(${sigma.a.toFixed(2)}²·rem/48 + ${sigma.b.toFixed(2)}²)   (actual 18·√(rem/48))\n`);

console.log('Peso óptimo del ritmo en vivo por minuto (train) frente a la fórmula t/(t+K):');
console.log(' min   óptimo   t/(t+K)   t/(t+12)');
for (const t of CHECKPOINTS) {
  console.log(`${String(t).padStart(4)}   ${pct(optimalWeight(byT(train, t)))}    ${pct(t / (t + K))}    ${pct(t / (t + 12))}`);
}

const models = [
  ['Lineal (original)', linear],
  ['Solo línea O/U', lineOnly],
  ['Mezcla K=12 (actual)', current],
  [`Mezcla K=${K}`, base],
  [`Mezcla K=${K} + final`, full]
];

for (const [name, rows] of [['TEST · 2025-26 desde ' + SPLIT_DATE, test], ['TEST · playoffs 2025-26', testPO], ['TEST · 2026-27', testNew]]) {
  if (!rows.length) continue;
  console.log(`\n${name}: RMSE (puntos) por minuto de juego`);
  console.log(' min ' + models.map(m => m[0].slice(0, 22).padStart(23)).join(''));
  for (const t of CHECKPOINTS) {
    console.log(String(t).padStart(4) + ' ' + models.map(([, f]) => f1(stats(byT(rows, t), f).rmse).padStart(23)).join(''));
  }
  console.log(' tot ' + models.map(([, f]) => f1(stats(rows, f).rmse).padStart(23)).join(''));
  console.log(' MAE ' + models.map(([, f]) => f1(stats(rows, f).mae).padStart(23)).join(''));
  console.log('sesgo' + models.map(([, f]) => f1(stats(rows, f).bias).padStart(23)).join(''));

  const oldSg = { a: 18, b: 0 };
  console.log(`\nCobertura del rango "68 %": calibrado ${pct(coverage(rows, full, sigma, q68))} · actual ${pct(coverage(rows, current, oldSg, 1))}`);
  console.log(`Cobertura del rango "90 %": calibrado ${pct(coverage(rows, full, sigma, q90))} · actual ${pct(coverage(rows, current, oldSg, 1.645))}`);

  const ov = overReport(rows, full, sigma, overScale);
  const ovUnscaled = overReport(rows, full, sigma, 1);
  console.log(`\nP(Over) con σ×${overScale} — Brier ${ov.brier.toFixed(4)} (sin escalar ${ovUnscaled.brier.toFixed(4)}; 0.25 = moneda al aire)`);
  console.log('  predicho   ocurrido      n');
  for (const b of ov.buckets) if (b.n) console.log(`   ${pct(b.p / b.n)}     ${pct(b.hit / b.n)}  ${String(b.n).padStart(5)}`);
}

// ── Rangos por minuto: fórmula frente a tabla medida (ajustada solo con train)
const trainMin = minuteSamples(trainGames);
const rangeTrain = fitRangeTable(trainMin, full);
console.log(`\nRangos medidos por minuto y |diferencia| (train) · escala de σ para P(Over): ${rangeTrain.over}`);
const BK = [[0, 1, 'Previa'], [1, 12, 'Q1'], [12, 24, 'Q2'], [24, 36, 'Q3'], [36, 42, 'Q4 1ª'], [42, 48, 'Q4 últ.6'], [0, 48, 'Todo']];
const evalRanges = (rows, useTable) => BK.map(([lo, hi, lab]) => {
  const rs = rows.filter(s => s.t >= lo && s.t < hi);
  let c68 = 0, c90 = 0, br = 0, ll = 0, nb = 0;
  for (const s of rs) {
    const e = Math.abs(s.final - full(s));
    let h68, h90, so;
    if (useTable) { const r = M.rangeAt(rangeTrain, s.rem, s.margin); h68 = r.s68; h90 = r.s90; so = r.sOver; }
    else { const sg = sigmaOf(sigma, s.rem); h68 = q68 * sg; h90 = q90 * sg; so = overScale * sg; }
    if (e <= h68) c68++;
    if (e <= h90) c90++;
    if (s.final !== s.line) {
      const y = s.final > s.line ? 1 : 0, p = Math.min(1 - 1e-6, Math.max(1e-6, 1 - normCdf((s.line - full(s)) / so)));
      br += (p - y) ** 2; ll -= y ? Math.log(p) : Math.log(1 - p); nb++;
    }
  }
  return { lab, c68: c68 / rs.length, c90: c90 / rs.length, br: br / nb, ll: ll / nb };
});
for (const [name, set] of [['2025-26 desde ' + SPLIT_DATE, testGames], ['2026-27', newGames]]) {
  if (!set.length) continue;
  const rows = minuteSamples(set);
  const a = evalRanges(rows, false), b = evalRanges(rows, true);
  console.log(`\n  ${name} (${set.length} partidos) — cobertura 68 % · 90 % · Brier P(Over) · log-loss   [fórmula → tabla]`);
  a.forEach((x, i) => console.log(`   ${x.lab.padEnd(9)} ${pct(x.c68)} → ${pct(b[i].c68)}   ${pct(x.c90)} → ${pct(b[i].c90)}   ${x.br.toFixed(4)} → ${b[i].br.toFixed(4)}   ${x.ll.toFixed(4)} → ${b[i].ll.toFixed(4)}`));
}

// ── Racha y z-score del ritmo
const tailTrain = fitRunTail(trainGames);
const kSig = tailTrain.findIndex(p => p < 0.05);
console.log(`\nRachas (train): P(racha en curso ≥ k) — ≥8: ${pct(tailTrain[8])} · ≥10: ${pct(tailTrain[10])} · ≥12: ${pct(tailTrain[12])} · "significativa" (<5 %) desde ${kSig} pts`);
for (const [name, set] of [['2025-26 desde ' + SPLIT_DATE, testGames], ['2026-27', newGames]]) {
  if (!set.length) continue;
  const tl = fitRunTail(set);
  console.log(`  ${name}: momentos con racha ≥ ${kSig} pts (marcada significativa): ${pct(tl[kSig])}`);
}
const psTrain = fitPaceSigma(trainGames);
console.log(`\nσ del z-score del ritmo (train): var = ${psTrain.c}²·x + ${psTrain.d}²·x²`);
for (const [name, set] of [['2025-26 desde ' + SPLIT_DATE, testGames], ['2026-27', newGames]]) {
  if (!set.length) continue;
  const line = [6, 12, 24, 36].map(t => {
    const z = set.map(g => M.paceZScore({ elapsedSec: t * 60, points: scoreAt(g, t * 60).pts, line: g.line, config: { paceSigma: psTrain } }).z);
    const sd = Math.sqrt(z.reduce((a, v) => a + v * v, 0) / z.length);
    return `min ${t}: d.t. ${sd.toFixed(2)}, |z|≥2 ${pct(z.filter(v => Math.abs(v) >= 2).length / z.length)}`;
  });
  console.log(`  ${name}: ${line.join(' · ')}`);
}

console.log('\nAjuste de final de partido (train, puntos añadidos) por |diferencia|:');
console.log(' min ' + MARGIN_BUCKETS.map(([lo, hi]) => `${lo}-${hi === 99 ? '+' : hi}`.padStart(14)).join(''));
for (const t of Object.keys(endgame.byMinute)) {
  console.log(String(t).padStart(4) + ' ' + endgame.byMinute[t].map((adj, i) => `${adj >= 0 ? '+' : ''}${adj.toFixed(1)} (n=${endgame.counts[t][i]})`.padStart(14)).join(''));
}

if (process.argv.includes('--write')) {
  const all = samples(regular);
  const Kall = fitK(all);
  const eg = fitEndgame(all, blendK(Kall));
  const fullAll = s => blendK(Kall)(s) + endgameAdj(eg, s.t, s.margin);
  const sg = fitSigma(all, fullAll);
  const s68 = intervalScale(all, fullAll, sg, 0.683);
  const s90 = intervalScale(all, fullAll, sg, 0.90);
  const sOver = fitOverScale(all, fullAll, sg);
  const avg = regular.reduce((a, g) => a + g.awayFinal + g.homeFinal, 0) / regular.length;
  const cal = {
    generated: new Date().toISOString().slice(0, 10),
    games: regular.length,
    seasonRange: [regular.map(g => g.date).sort()[0], regular.map(g => g.date).sort().pop()],
    leagueAvgTotal: Math.round(avg * 10) / 10,
    // null = el ritmo en vivo no pesa (con K ≥ 500 pesaría < 5 % en el descanso)
    priorWeightMin: Number.isFinite(Kall) && Kall < 500 ? Kall : null,
    sigma: { a: +sg.a.toFixed(2), b: +sg.b.toFixed(2) },
    interval: { q68: +s68.toFixed(3), q90: +s90.toFixed(3), over: sOver },
    endgame: { marginBuckets: eg.marginBuckets, byMinute: eg.byMinute },
    rangeTable: fitRangeTable(minuteSamples(regular), fullAll),
    runTail: fitRunTail(regular),
    paceSigma: fitPaceSigma(regular)
  };
  const file = path.join(ROOT, 'js', 'calibration.js');
  fs.writeFileSync(file,
    '// Generado por tools/calibrate.js — no editar a mano.\n' +
    // Las tablas, en una línea por fila para que el archivo siga siendo legible
    '(function (root) {\n  var CAL = ' + JSON.stringify(cal, (k, v) => Array.isArray(v) && v.every(x => typeof x === 'number') ? JSON.stringify(v) : v, 2)
      .replace(/"(\[[^"]*\])"/g, '$1').replace(/\n/g, '\n  ') + ';\n' +
    "  if (typeof module !== 'undefined' && module.exports) module.exports = CAL;\n" +
    '  else root.NBACalibration = CAL;\n' +
    "})(typeof window !== 'undefined' ? window : this);\n");
  console.log(`\nEscrito ${file} (ajustado con los ${regular.length} partidos de temporada regular)`);
}
