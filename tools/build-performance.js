/*
 * Rendimiento del modelo en partidos terminados → data/performance.js
 *
 * Para cada partido se rehace lo que la app habría mostrado en tres momentos
 * (descanso, fin del Q3 y mitad del Q4) con la calibración vigente, y se compara
 * con el resultado real y, si se grabó, con la línea en vivo de ese momento.
 * También la probabilidad de victoria y la proyección de cada cuarto al empezar.
 *
 *   node tools/build-performance.js                     → partidos de los días grabados por record-live
 *   node tools/build-performance.js 2026-10-21 2026-10-23 → además, ese rango de fechas (sin línea en vivo)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../js/metrics.js');
const QD = require('../js/quarter-dist.js');

const ROOT = path.join(__dirname, '..');
const SNAPS = path.join(ROOT, 'data', 'live_snapshots.jsonl');
const OUT = path.join(ROOT, 'data', 'performance.js');
const B = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const MOMENTS = [['Descanso', 1440], ['Fin Q3', 2160], ['Q4 6:00', 2520]];

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJSON(url) {
  for (let i = 1; i <= 4; i++) {
    try { const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }); if (r.ok) return r.json(); } catch (e) { /* reintento */ }
    await sleep(800 * i);
  }
  throw new Error('No se pudo leer ' + url);
}

function readSnapshots() {
  const snaps = {};
  if (!fs.existsSync(SNAPS)) return snaps;
  for (const line of fs.readFileSync(SNAPS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.type !== 'snap') continue;
    (snaps[r.id] = snaps[r.id] || []).push(r);
  }
  return snaps;
}

// Línea en vivo grabada más cercana (≤ 90 s de juego) al momento t, con el partido en juego
function liveLineAt(list, t) {
  let best = null;
  for (const s of list || []) {
    if (!Number.isFinite(s.liveLine) || s.statusName !== 'STATUS_IN_PROGRESS' && s.statusName !== 'STATUS_HALFTIME' && s.statusName !== 'STATUS_END_PERIOD') continue;
    const d = Math.abs(s.elapsedSec - t);
    if (d <= 90 && (!best || d < best.d)) best = { d, line: s.liveLine };
  }
  return best ? best.line : null;
}

function evaluateGame(sum, ev, snaps) {
  const comp = sum.header.competitions[0];
  const side = h => comp.competitors.find(c => c.homeAway === h);
  const home = side('home'), away = side('away');
  const final = Number(home.score) + Number(away.score);
  const pc = (sum.pickcenter || []).find(p => Number.isFinite(p.overUnder));
  const line = pc ? pc.overUnder : null, spread = pc && Number.isFinite(pc.spread) ? pc.spread : null;
  const tl = [];
  for (const p of sum.plays || []) {
    const t = M.playElapsedSec(p);
    if (t !== null && Number.isFinite(p.awayScore)) tl.push([t, p.awayScore, p.homeScore]);
  }
  const at = sec => { let a = 0, h = 0; for (const [t, x, y] of tl) { if (t > sec) break; a = x; h = y; } return [a, h]; };
  const homeWon = Number(home.score) > Number(away.score);

  const moments = MOMENTS.map(([label, t]) => {
    const [a, h] = at(t);
    const p = M.projectTotal({ points: a + h, elapsedSec: t, remainingSec: 2880 - t, line, margin: a - h });
    const w = M.winProbability({ margin: h - a, remainingSec: 2880 - t, spread });
    const live = liveLineAt(snaps, t);
    return {
      label, score: `${a}-${h}`, proj: +p.adjusted.toFixed(1), lo: Math.round(p.low), hi: Math.round(p.high),
      err: +(final - p.adjusted).toFixed(1), in68: final >= p.low && final <= p.high,
      live, liveErr: live === null ? null : +(final - live).toFixed(1),
      pHome: +w.pHome.toFixed(3)
    };
  });

  // Proyección de cada cuarto al empezar (con la distribución y el contexto del partido)
  const quarters = [1, 2, 3, 4].map(q => {
    const [a0, h0] = at((q - 1) * 720), [a1, h1] = at(q * 720);
    const actual = (a1 - a0) + (h1 - h0);
    const st = Object.assign({ group: q === 4 ? 'q4' : 'q13', remSec: 720, aPts: 0, hPts: 0 }, M.quarterShifts(720, line, spread));
    const pp = M.periodProjections(QD, { clock: { state: 'pre', period: 0 }, awayLs: [], homeLs: [], line, spread });
    const s = pp.quarters[q - 1].total;
    return { q, proj: +s.mean.toFixed(1), lo: s.lo, hi: s.hi, actual, in80: actual >= s.lo && actual <= s.hi };
  });

  return {
    id: ev.id, date: ev.date.slice(0, 10), away: away.team.abbreviation, home: home.team.abbreviation,
    awayScore: Number(away.score), homeScore: Number(home.score), final, line, spread, homeWon,
    pregameHome: +M.winProbability({ margin: 0, remainingSec: 2880, spread }).pHome.toFixed(3),
    moments, quarters
  };
}

async function main() {
  const snaps = readSnapshots();
  const ids = new Set(Object.keys(snaps));
  const days = new Set();
  // Días de los partidos grabados (fecha ESPN del snapshot)
  for (const list of Object.values(snaps)) if (list[0] && list[0].date) days.add(list[0].date.replace(/-/g, ''));
  // Rango opcional de fechas
  const [from, to] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  if (from) {
    for (let d = new Date(from + 'T12:00:00Z'); d <= new Date((to || from) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) days.add(d.toISOString().slice(0, 10).replace(/-/g, ''));
  }

  const prev = fs.existsSync(OUT) ? (() => { try { return JSON.parse(fs.readFileSync(OUT, 'utf8').replace(/^[\s\S]*?window\.NBAPerformance = /, '').replace(/;\s*$/, '')); } catch (e) { return null; } })() : null;
  const byId = {};
  (prev && prev.games || []).forEach(g => { byId[g.id] = g; });

  for (const day of [...days].sort()) {
    const sb = await getJSON(`${B}/scoreboard?dates=${day}`);
    for (const ev of sb.events || []) {
      if (!ev.status.type.completed || (ev.season && ev.season.type !== 2 && ev.season.type !== 3)) continue;
      if (!from && !ids.has(ev.id)) continue;          // sin rango: solo los grabados
      // Ya evaluado y sin grabación en vivo: el resultado no cambia, no se vuelve a pedir.
      // (Antes se repedían todos y la ejecución nocturna superaba su límite de 5 min.)
      if (byId[ev.id] && !ids.has(ev.id) && !process.argv.includes('--all')) continue;
      try {
        const sum = await getJSON(`${B}/summary?event=${ev.id}`);
        byId[ev.id] = evaluateGame(sum, ev, snaps[ev.id]);
        console.log(`  ${byId[ev.id].date} ${byId[ev.id].away}@${byId[ev.id].home} ${byId[ev.id].final} (línea ${byId[ev.id].line})`);
      } catch (e) { console.log('  error en', ev.id, e.message); }
    }
  }
  const games = Object.values(byId).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  fs.writeFileSync(OUT, '// Generado por tools/build-performance.js — no editar a mano.\nwindow.NBAPerformance = ' +
    JSON.stringify({ generated: new Date().toISOString(), games }) + ';\n');
  console.log(`Escrito ${OUT}: ${games.length} partidos`);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { evaluateGame };
