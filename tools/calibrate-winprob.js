/*
 * Calibra la probabilidad de victoria y el margen final en vivo.
 *
 * Modelo (estilo Inpredictable: margen, tiempo restante y spread previo):
 *   margen final del local = margen actual + μ + ε
 *   μ = k · (−spread) · (tiempo restante / 48)     → lo que el spread anticipa para lo que falta
 *   ε ~ Normal(0, √(a²·rem/48 + b²))               → incertidumbre que se reduce con el tiempo
 * (spread de ESPN: negativo = local favorito). Incluye prórrogas en el margen final.
 *
 * Ajuste con la temporada regular antes de SPLIT y validación después.
 *   node tools/calibrate-winprob.js            → informe
 *   node tools/calibrate-winprob.js --write    → js/winprob-cal.js con toda la temporada
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../js/metrics.js');

const ROOT = path.join(__dirname, '..');
const SPLIT = process.env.SPLIT || '2026-02-15';
const CHECKPOINTS = [0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 44, 45, 46, 47];

// 2025-26 y, si existe, la temporada actual (data/games-2026-27.jsonl)
const DATA_FILES = ['games.jsonl', 'games-2026-27.jsonl'].map(f => path.join(ROOT, 'data', f)).filter(f => fs.existsSync(f));
const NEW_SEASON = '2026-07-01';
const games = DATA_FILES.flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(JSON.parse))
  .filter(g => g.seasonType === 2 && g.periods >= 4 && Number.isFinite(g.spread))
  .filter(g => { const l = g.timeline[g.timeline.length - 1]; return Math.abs(l[1] - g.awayFinal) + Math.abs(l[2] - g.homeFinal) <= 2; });

function marginAt(g, sec) {
  let a = 0, h = 0;
  for (const [t, as, hs] of g.timeline) { if (t > sec) break; a = as; h = hs; }
  return h - a;
}
function samples(set) {
  const out = [];
  for (const g of set) {
    const final = g.homeFinal - g.awayFinal;
    for (const t of CHECKPOINTS) out.push({ t, r: (48 - t) / 48, m: marginAt(g, t * 60), s: g.spread, final });
  }
  return out;
}
const train = samples(games.filter(g => g.date < SPLIT));
const test = samples(games.filter(g => g.date >= SPLIT && g.date < NEW_SEASON));
const testNew = samples(games.filter(g => g.date >= NEW_SEASON));

/*
 * Semiancho del rango 80 % del margen final, medido por minuto (0–47):
 * cuantil 80 % de |margen final − media del modelo|, suavizado entre minutos
 * vecinos (±2; ±1 desde el 42). Sustituye a 1.28·√(a²·rem/48 + b²), que
 * quedaba estrecho a mitad de partido y ancho en los dos últimos minutos.
 */
function fitMarginQ80(set, c) {
  const raw = [];
  for (let t = 0; t <= 47; t++) {
    const r = (48 - t) / 48;
    const e = set.map(g => Math.abs(g.homeFinal - g.awayFinal - marginAt(g, t * 60) - c.k * (-g.spread) * r)).sort((x, y) => x - y);
    raw.push(e[Math.floor(0.8 * (e.length - 1))]);
  }
  return raw.map((v, t) => {
    if (t === 0) return +v.toFixed(2);
    const w = t >= 42 ? 1 : 2, vals = [];
    for (let u = Math.max(1, t - w); u <= Math.min(47, t + w); u++) vals.push(raw[u]);
    return +(vals.reduce((a, x) => a + x, 0) / vals.length).toFixed(2);
  });
}

function fit(rows) {
  // k: mínimos cuadrados sin término independiente de (final − m) sobre (−s·r)
  let xy = 0, xx = 0;
  for (const x of rows) { const v = -x.s * x.r; xy += v * (x.final - x.m); xx += v * v; }
  const k = xx ? xy / xx : 0;
  // varianza del residuo por minuto → a²·r + b²
  const byT = {};
  for (const x of rows) {
    const e = x.final - x.m - k * (-x.s) * x.r;
    (byT[x.t] = byT[x.t] || []).push(e * e);
  }
  const pts = Object.entries(byT).map(([t, v]) => ({ x: (48 - t) / 48, v: v.reduce((a, b) => a + b, 0) / v.length }));
  const mx = pts.reduce((a, p) => a + p.x, 0) / pts.length, mv = pts.reduce((a, p) => a + p.v, 0) / pts.length;
  const slope = pts.reduce((a, p) => a + (p.x - mx) * (p.v - mv), 0) / pts.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  const base = { k, a: Math.sqrt(Math.max(0, slope)), b: Math.sqrt(Math.max(0, mv - slope * mx)), pScale: 1 };
  // La varianza se infla con las palizas (colas largas): se ajusta aparte una
  // escala de σ para la probabilidad, junto con k, minimizando el log-loss.
  let best = { ll: Infinity };
  for (let kk = 0.6; kk <= 2.4001; kk += 0.05) for (let sc = 0.6; sc <= 2.0001; sc += 0.05) {
    const c = Object.assign({}, base, { k: kk, pScale: sc });
    let ll = 0;
    for (const x of rows) {
      const p = Math.min(1 - 1e-6, Math.max(1e-6, M.winProbability({ margin: x.m, remainingSec: x.r * 2880, spread: x.s, config: c }).pHome));
      const y = x.final > 0 ? 1 : 0;
      ll -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
    }
    if (ll < best.ll) best = { ll, k: kk, sc };
  }
  return Object.assign(base, { kWin: +best.k.toFixed(2), pScale: +best.sc.toFixed(2) });
}

const cfg = fit(train);
const pWin = (x, c) => M.winProbability({ margin: x.m, remainingSec: x.r * 2880, spread: x.s, config: c }).pHome;

function evaluate(rows, c) {
  let brier = 0, ll = 0, n = 0, inside = 0;
  const buckets = Array.from({ length: 10 }, () => ({ n: 0, p: 0, y: 0 }));
  for (const x of rows) {
    const w = M.winProbability({ margin: x.m, remainingSec: x.r * 2880, spread: x.s, config: c });
    const y = x.final > 0 ? 1 : 0;
    const p = Math.min(1 - 1e-6, Math.max(1e-6, w.pHome));
    brier += (p - y) ** 2; ll += -(y * Math.log(p) + (1 - y) * Math.log(1 - p)); n++;
    if (x.final >= w.lo && x.final <= w.hi) inside++;
    const b = buckets[Math.min(9, Math.floor(p * 10))]; b.n++; b.p += p; b.y += y;
  }
  return { brier: brier / n, logloss: ll / n, cover80: inside / n, buckets, n };
}

const pct = v => (v * 100).toFixed(1).padStart(5) + '%';
console.log(`Partidos con spread: ${games.length} · train antes de ${SPLIT}: ${train.length / CHECKPOINTS.length} · test: ${test.length / CHECKPOINTS.length}`);
console.log(`Ajuste: k (margen) = ${cfg.k.toFixed(3)} · σ(rem) = √(${cfg.a.toFixed(2)}²·rem/48 + ${cfg.b.toFixed(2)}²) · para la probabilidad: k = ${cfg.kWin}, σ × ${cfg.pScale}`);

const noSpread = Object.assign({}, cfg, { k: 0, kWin: 0 });
const unscaled = Object.assign({}, cfg, { kWin: cfg.k, pScale: 1 });
const ev = evaluate(test, cfg), ev0 = evaluate(test, noSpread), evU = evaluate(test, unscaled);
console.log(`\nTEST (Brier menor es mejor; 0.25 = moneda al aire)`);
console.log(`  con spread:  Brier ${ev.brier.toFixed(4)} · log-loss ${ev.logloss.toFixed(4)} · el margen final cayó en el rango 80 % el ${pct(ev.cover80)}`);
console.log(`  sin spread:  Brier ${ev0.brier.toFixed(4)} · log-loss ${ev0.logloss.toFixed(4)}`);
console.log('\n  predicho   ocurrido      n');
for (const b of ev.buckets) if (b.n) console.log(`   ${pct(b.p / b.n)}     ${pct(b.y / b.n)}  ${String(b.n).padStart(5)}`);
console.log('\nBrier por momento del partido (test):');
for (const t of [0, 12, 24, 36, 42, 46]) {
  const r = test.filter(x => x.t === t);
  console.log(`  min ${String(t).padStart(2)}: ${evaluate(r, cfg).brier.toFixed(4)}`);
}

// Escala de σ para P(cubrir el spread), por log-loss (cada 2 min de juego)
function fitCoverScale(set, c) {
  const rows = [];
  for (const g of set) {
    const fm = g.homeFinal - g.awayFinal;
    if (fm + g.spread === 0) continue;
    for (let t = 1; t <= 47; t += 2) {
      const w = M.winProbability({ margin: marginAt(g, t * 60), remainingSec: 2880 - t * 60, spread: g.spread, config: Object.assign({}, c, { coverScale: 1 }) });
      rows.push({ mean: w.mean, s: w.sigma, sp: g.spread, y: fm + g.spread > 0 ? 1 : 0 });
    }
  }
  let best = { sc: 1, ll: Infinity };
  for (let sc = 0.9; sc <= 1.6001; sc += 0.01) {
    let ll = 0;
    for (const r of rows) { const p = Math.min(1 - 1e-6, Math.max(1e-6, 1 - M.normCdf((-r.sp - r.mean) / (r.s * sc)))); ll -= r.y ? Math.log(p) : Math.log(1 - p); }
    if (ll < best.ll) best = { sc, ll };
  }
  return Math.round(best.sc * 100) / 100;
}

// Rango del margen y P(cubrir): fórmula frente a tabla medida (ajustada con train)
const q80 = fitMarginQ80(games.filter(g => g.date < SPLIT), cfg);
const coverSc = fitCoverScale(games.filter(g => g.date < SPLIT), Object.assign({}, cfg, { marginQ80: q80 }));
console.log(`\nEscala de σ para P(cubrir), ajustada con train: ${coverSc}`);
const withTable = Object.assign({}, cfg, { marginQ80: q80, coverScale: coverSc });
const coverBrier = (rows, c) => {
  let b = 0, n = 0;
  for (const x of rows) {
    const cov = x.final + x.s;   // local + spread > 0 ⇔ el local cubre
    if (cov === 0) continue;
    const p = M.winProbability({ margin: x.m, remainingSec: x.r * 2880, spread: x.s, config: c }).pHomeCover;
    b += (p - (cov > 0 ? 1 : 0)) ** 2; n++;
  }
  return b / n;
};
for (const [name, rows] of [['2025-26 desde ' + SPLIT, test], ['2026-27', testNew]]) {
  if (!rows.length) continue;
  console.log(`\nMargen ${name} — rango 80 % cubre · Brier P(cubrir el spread)   [fórmula → tabla]`);
  for (const [lo, hi, lab] of [[0, 1, 'Previa'], [1, 24, 'H1'], [24, 42, 'Q3–Q4 1ª'], [42, 48, 'últ. 6 min'], [0, 48, 'Todo']]) {
    const r = rows.filter(x => x.t >= lo && x.t < hi);
    const a = evaluate(r, cfg), b = evaluate(r, withTable);
    console.log(`  ${lab.padEnd(11)} ${pct(a.cover80)} → ${pct(b.cover80)}   ${coverBrier(r, cfg).toFixed(4)} → ${coverBrier(r, withTable).toFixed(4)}   (P(gana) Brier ${a.brier.toFixed(4)})`);
  }
}

if (process.argv.includes('--write')) {
  const all = fit(samples(games));
  const mq = fitMarginQ80(games, all);
  const out = { generated: new Date().toISOString().slice(0, 10), games: games.length, k: +all.k.toFixed(4), a: +all.a.toFixed(3), b: +all.b.toFixed(3), kWin: all.kWin, pScale: all.pScale, marginQ80: mq, coverScale: fitCoverScale(games, Object.assign({}, all, { marginQ80: mq })) };
  const file = path.join(ROOT, 'js', 'winprob-cal.js');
  fs.writeFileSync(file, '// Generado por tools/calibrate-winprob.js — no editar a mano.\n(function (root) {\n  var W = ' + JSON.stringify(out) +
    ";\n  if (typeof module !== 'undefined' && module.exports) module.exports = W;\n  else root.NBAWinProbCal = W;\n})(typeof window !== 'undefined' ? window : this);\n");
  console.log(`\nEscrito ${file}: ${JSON.stringify(out)}`);
}
