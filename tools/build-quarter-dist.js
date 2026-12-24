/*
 * Distribuciones empíricas de los puntos que se anotan en lo que queda de un
 * cuarto, para los mercados de cuarto (total, total de equipo, hándicap).
 *
 * Para cada tiempo restante (múltiplos de 10 s) se cuenta, en toda la
 * temporada, cuántos puntos se anotaron en esa ventana final del cuarto:
 *   t = total de ambos equipos, m = un equipo, d = diferencia (equipo − rival)
 * Q1–Q3 se agrupan (comportamiento similar); el Q4 va aparte porque al final
 * hay faltas intencionales.
 *
 *   node tools/build-quarter-dist.js           → validación (train/test) + informe
 *   node tools/build-quarter-dist.js --write   → genera js/quarter-dist.js con toda la temporada
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../js/metrics.js');

const ROOT = path.join(__dirname, '..');
const SPLIT_DATE = process.env.SPLIT || '2026-02-15';
const STEP = 10;
const GROUPS = { q13: [1, 2, 3], q4: [4] };

const games = fs.readFileSync(path.join(ROOT, 'data', 'games.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(JSON.parse)
  .filter(g => g.seasonType === 2 && g.periods >= 4)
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
  return [a, h];
}

// Puntos [visitante, local] en los últimos `rem` segundos del cuarto q.
function windowPts(g, q, rem) {
  const end = q * 720;
  const [a0, h0] = scoreAt(g, end - rem);
  const [a1, h1] = scoreAt(g, end);
  return [a1 - a0, h1 - h0];
}

const add = (hist, v) => { hist[v] = (hist[v] || 0) + 1; };

function build(set) {
  const out = {};
  for (const [name, quarters] of Object.entries(GROUPS)) {
    const byRem = {};
    for (let rem = STEP; rem <= 720; rem += STEP) {
      const t = [], m = [], d = {};
      for (const g of set) for (const q of quarters) {
        const [a, h] = windowPts(g, q, rem);
        add(t, a + h);
        add(m, a); add(m, h);
        d[h - a] = (d[h - a] || 0) + 1; d[a - h] = (d[a - h] || 0) + 1;
      }
      const dKeys = Object.keys(d).map(Number);
      const off = Math.min(...dKeys);
      const dc = [];
      for (let k = off; k <= Math.max(...dKeys); k++) dc.push(d[k] || 0);
      byRem[rem] = { t: Array.from(t, v => v || 0), m: Array.from(m, v => v || 0), d: { off, c: dc } };
    }
    out[name] = { n: set.length * quarters.length, byRem };
  }
  return { step: STEP, groups: out };
}

// ── Validación: distribución de train frente a resultados de test ─────

// useCtx: desplaza la distribución según la línea O/U y el spread del partido.
function validate(dist, set, useCtx, leagueAvg) {
  const types = {};
  const all = { brier: 0, n: 0, buckets: Array.from({ length: 10 }, () => ({ n: 0, p: 0, hit: 0 })) };
  const score = (type, p, y) => {
    const T = types[type] || (types[type] = { brier: 0, n: 0 });
    T.brier += (p - y) ** 2; T.n++;
    all.brier += (p - y) ** 2; all.n++;
    const b = all.buckets[Math.min(9, Math.floor(p * 10))];
    b.n++; b.p += p; b.hit += y;
  };
  // Líneas .5 alrededor de lo habitual. Para que el contexto se ponga a prueba
  // de verdad, las líneas NO se ajustan al partido (como haría una casa
  // ingenua); si el contexto aporta, el Brier debe bajar.
  for (const g of set) for (const q of [1, 2, 3, 4]) for (const rem of [30, 60, 90, 120, 180, 240, 360, 480, 600, 720]) {
    const [a, h] = windowPts(g, q, rem);
    const st = Object.assign({ group: q === 4 ? 'q4' : 'q13', remSec: rem, aPts: 0, hPts: 0 },
      useCtx ? M.quarterShifts(rem, g.line, g.spread, leagueAvg) : {});
    const mean = rem / 60 * 4.8;
    for (const dl of [-4, -1, 2, 5]) {
      const line = Math.round(mean + dl) + 0.5;
      score('total', M.quarterMarket(dist, st, { type: 'total', line }).pOver, a + h > line ? 1 : 0);
    }
    for (const line of [Math.round(mean / 2) - 1.5, Math.round(mean / 2) + 0.5]) {
      score('equipo', M.quarterMarket(dist, st, { type: 'home', line }).pOver, h > line ? 1 : 0);
      score('equipo', M.quarterMarket(dist, st, { type: 'away', line }).pOver, a > line ? 1 : 0);
    }
    for (const line of [-3.5, -0.5, 2.5]) {
      score('hándicap', M.quarterMarket(dist, st, { type: 'spread', line }).pOver, h - a + line > 0 ? 1 : 0);
    }
  }
  for (const T of Object.values(types)) T.brier /= T.n;
  return { brier: all.brier / all.n, n: all.n, buckets: all.buckets, types };
}

const pct = v => (v * 100).toFixed(1).padStart(5) + '%';

const train = games.filter(g => g.date < SPLIT_DATE);
const test = games.filter(g => g.date >= SPLIT_DATE);
console.log(`Partidos: ${games.length} (train ${train.length} antes de ${SPLIT_DATE}, test ${test.length})`);
const trainDist = build(train);
const trainAvg = train.reduce((s, g) => s + g.awayFinal + g.homeFinal, 0) / train.length;
const v0 = validate(trainDist, test, false);
const v = validate(trainDist, test, true, trainAvg);
console.log(`\nValidación en test (Brier, menor es mejor; 0.25 = moneda al aire)`);
console.log('Mercado      solo liga   con contexto del partido');
for (const k of Object.keys(v.types)) console.log(`${k.padEnd(12)} ${v0.types[k].brier.toFixed(4).padStart(9)}   ${v.types[k].brier.toFixed(4).padStart(9)}`);
console.log(`${'todos'.padEnd(12)} ${v0.brier.toFixed(4).padStart(9)}   ${v.brier.toFixed(4).padStart(9)}`);
console.log('\nFiabilidad con contexto:\n  predicho   ocurrido       n');
for (const b of v.buckets) if (b.n) console.log(`   ${pct(b.p / b.n)}     ${pct(b.hit / b.n)}  ${String(b.n).padStart(6)}`);

// ── Validación de la proyección por cuarto y por mitad (M.periodProjections) ──
// Para cada partido de test se proyecta desde tres momentos y se mide si el
// rango del 80 % contiene el resultado real (objetivo ≈ 80 %) y el sesgo.
{
  const stat = {};
  const add = (key, s, actual) => {
    const r = stat[key] || (stat[key] = { n: 0, inside: 0, err: 0, ae: 0 });
    r.n++; r.inside += actual >= s.lo && actual <= s.hi ? 1 : 0; r.err += actual - s.mean; r.ae += Math.abs(actual - s.mean);
  };
  const qPts = (g, q) => { const e = q * 720, [a0, h0] = scoreAt(g, e - 720), [a1, h1] = scoreAt(g, e); return [a1 - a0, h1 - h0]; };
  const moments = [
    ['antes del partido', { state: 'pre', period: 0, periodElapsedSec: 0, inBreak: false }, 0],
    ['en el descanso', { state: 'in', period: 2, periodElapsedSec: 720, inBreak: true }, 1440],
    ['Q3 a falta de 6:00', { state: 'in', period: 3, periodElapsedSec: 360, inBreak: false }, 1800]
  ];
  for (const g of test) {
    if (!Number.isFinite(g.line)) continue;
    const Q = [1, 2, 3, 4].map(q => qPts(g, q));
    for (const [name, clock, t] of moments) {
      const lsA = [], lsH = [];
      for (let q = 1; q <= 4; q++) {
        const s = (q - 1) * 720, e = Math.min(q * 720, t);
        if (e <= s) break;
        const [a0, h0] = scoreAt(g, s), [a1, h1] = scoreAt(g, e);
        lsA.push(a1 - a0); lsH.push(h1 - h0);
      }
      const pp = M.periodProjections(trainDist, { clock, awayLs: lsA, homeLs: lsH, line: g.line, spread: g.spread });
      pp.quarters.forEach((p, i) => {
        if (p.status === 'final') return;
        add(`${name} · ${p.label} total`, p.total, Q[i][0] + Q[i][1]);
        add(`${name} · ${p.label} equipo`, p.home, Q[i][1]);
        add(`${name} · ${p.label} equipo`, p.away, Q[i][0]);
      });
      pp.halves.forEach((p, k) => {
        if (p.status === 'final') return;
        const [x, y] = k === 0 ? [Q[0], Q[1]] : [Q[2], Q[3]];
        add(`${name} · ${p.label} total`, p.total, x[0] + x[1] + y[0] + y[1]);
        add(`${name} · ${p.label} equipo`, p.home, x[1] + y[1]);
        add(`${name} · ${p.label} equipo`, p.away, x[0] + y[0]);
      });
    }
  }
  console.log('\nProyección por cuarto y mitad (test): cobertura del rango 80 % · sesgo · error medio');
  for (const [k, r] of Object.entries(stat)) {
    console.log(`  ${k.padEnd(36)} ${pct(r.inside / r.n)}   sesgo ${(r.err / r.n >= 0 ? '+' : '') + (r.err / r.n).toFixed(1).padStart(4)}   MAE ${(r.ae / r.n).toFixed(1).padStart(4)}   n=${r.n}`);
  }
}

if (process.argv.includes('--write')) {
  const dist = build(games);
  dist.generated = new Date().toISOString().slice(0, 10);
  dist.games = games.length;
  // Total medio de los partidos con que se construyeron las distribuciones: es
  // la referencia del desplazamiento por la línea O/U (M.quarterShifts). Si se
  // tomara la media de js/calibration.js, que puede incluir otra temporada,
  // las proyecciones por cuarto quedarían desplazadas.
  dist.leagueAvgTotal = +(games.reduce((s, g) => s + g.awayFinal + g.homeFinal, 0) / games.length).toFixed(1);
  const file = path.join(ROOT, 'js', 'quarter-dist.js');
  fs.writeFileSync(file,
    '// Generado por tools/build-quarter-dist.js — no editar a mano.\n' +
    '(function (root) {\n  var D = ' + JSON.stringify(dist) + ';\n' +
    "  if (typeof module !== 'undefined' && module.exports) module.exports = D;\n" +
    '  else root.NBAQuarterDist = D;\n' +
    "})(typeof window !== 'undefined' ? window : this);\n");
  console.log(`\nEscrito ${file} (${(fs.statSync(file).size / 1024).toFixed(0)} KB, ${games.length} partidos)`);
}
