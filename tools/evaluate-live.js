/*
 * Compara, con los datos grabados por tools/record-live.js, qué predice mejor
 * el total final: nuestra proyección, la línea en vivo de la casa o una
 * mezcla de ambas. Usa la calibración vigente (js/calibration.js).
 *
 *   node tools/evaluate-live.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../js/metrics.js');

const FILE = path.join(__dirname, '..', 'data', 'live_snapshots.jsonl');
if (!fs.existsSync(FILE)) {
  console.log('Aún no hay datos. Ejecuta tools/record-live.js durante una jornada.');
  process.exit(0);
}

const recs = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const finals = new Map(recs.filter(r => r.type === 'final').map(r => [r.id, r.total]));
// Number.isFinite: el isFinite global da true con null (lo convierte a 0)
const snaps = recs.filter(r => r.type === 'snap' && finals.has(r.id) && Number.isFinite(r.liveLine) && Number.isFinite(r.preLine));

const games = new Set(snaps.map(s => s.id));
console.log(`Partidos completos con línea en vivo: ${games.size} · instantáneas: ${snaps.length}`);
if (games.size < 30) console.log('Aviso: con menos de ~30 partidos las diferencias no son fiables.\n');

const rows = snaps.map(s => {
  const p = M.projectTotal({
    points: s.aPts + s.hPts, elapsedSec: s.elapsedSec, remainingSec: s.remainingSec,
    line: s.preLine, margin: s.aPts - s.hPts
  });
  return { min: s.elapsedSec / 60, final: finals.get(s.id), ours: p.adjusted, live: s.liveLine, id: s.id };
});

const BUCKETS = [[0, 12, 'Q1'], [12, 24, 'Q2'], [24, 36, 'Q3'], [36, 48, 'Q4'], [48, 99, 'OT']];
const rmse = (rs, f) => Math.sqrt(rs.reduce((a, r) => a + (r.final - f(r)) ** 2, 0) / rs.length);
const blend = w => r => w * r.ours + (1 - w) * r.live;

// Peso óptimo de nuestra proyección frente a la línea en vivo (mínimos cuadrados)
let xy = 0, xx = 0;
for (const r of rows) { const x = r.ours - r.live; xy += x * (r.final - r.live); xx += x * x; }
const wOpt = xx > 0 ? Math.max(0, Math.min(1, xy / xx)) : 0.5;

console.log('Tramo     n   Nuestra   Línea vivo   Mezcla 50/50   Mezcla óptima (' + (wOpt * 100).toFixed(0) + '% nuestra)');
for (const [lo, hi, name] of BUCKETS.concat([[0, 99, 'Total']])) {
  const rs = rows.filter(r => r.min >= lo && r.min < hi);
  if (!rs.length) continue;
  console.log(`${name.padEnd(6)} ${String(rs.length).padStart(4)}   ${rmse(rs, r => r.ours).toFixed(2).padStart(7)}   ${rmse(rs, r => r.live).toFixed(2).padStart(10)}   ${rmse(rs, blend(0.5)).toFixed(2).padStart(12)}   ${rmse(rs, blend(wOpt)).toFixed(2).padStart(12)}`);
}
console.log('\n(RMSE en puntos del total final; menor es mejor. Las instantáneas de un mismo partido están correlacionadas: cuenta los partidos, no las filas.)');
