/*
 * Descarga partidos terminados de ESPN y guarda una versión reducida en
 * data/games.jsonl (una línea por partido). Es reanudable: los partidos ya
 * guardados no se vuelven a pedir.
 *
 *   node tools/collect.js 2025-10-21 2026-06-30
 *   node tools/collect.js 2026-10-20 2026-12-22 --out data/games-2026-27.jsonl
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../js/metrics.js');

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
// --out <archivo> guarda en otro archivo (p. ej. una temporada nueva sin
// mezclarla con data/games.jsonl, que usan las herramientas de calibración).
const outIdx = process.argv.indexOf('--out');
const OUT = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : path.join(__dirname, '..', 'data', 'games.jsonl');
const CONCURRENCY = 4;

const [from = '2025-10-21', to = '2026-06-30'] = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--out');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(1000 * i);
    }
  }
}

const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');

// Línea de cierre desde la API "core" de ESPN, para partidos cuyo summary
// no trae pickcenter (pasa con buena parte de la temporada 2025-26).
// Se descartan los proveedores "Live", que dan la línea en vivo final.
async function coreLine(id) {
  const d = await getJSON(`https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/${id}/competitions/${id}/odds`);
  const it = (d.items || []).find(o => Number.isFinite(o.overUnder) && !/live/i.test(o.provider && o.provider.name || ''));
  return it ? { line: it.overUnder, spread: Number.isFinite(it.spread) ? it.spread : null, provider: it.provider.name } : null;
}

// Reduce el summary a lo que necesita la calibración.
function trim(ev, sum) {
  const comp = ev.competitions[0];
  const side = s => comp.competitors.find(c => c.homeAway === s);
  const home = side('home'), away = side('away');
  const pc = (sum.pickcenter || []).find(p => Number.isFinite(p.overUnder));

  // Marcador acumulado solo cuando cambia: [segundo de juego, visitante, local]
  const timeline = [];
  let last = '0-0';
  for (const p of sum.plays || []) {
    const t = M.playElapsedSec(p);
    if (t === null || !Number.isFinite(p.awayScore) || !Number.isFinite(p.homeScore)) continue;
    const key = p.awayScore + '-' + p.homeScore;
    if (key === last) continue;
    last = key;
    timeline.push([Math.round(t * 10) / 10, p.awayScore, p.homeScore]);
  }

  return {
    id: ev.id,
    date: ev.date.slice(0, 10),
    seasonType: ev.season && ev.season.type,
    away: away.team.abbreviation,
    home: home.team.abbreviation,
    awayFinal: Number(away.score),
    homeFinal: Number(home.score),
    periods: ev.status.period,
    line: pc ? pc.overUnder : null,
    spread: pc && Number.isFinite(pc.spread) ? pc.spread : null,
    lineProvider: pc && pc.provider ? pc.provider.name : null,
    timeline
  };
}

// Completa la línea de los partidos guardados sin ella y reescribe el archivo.
async function backfillLines() {
  const games = fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const missing = games.filter(g => g.line === null);
  let ok = 0, n = 0;
  async function worker() {
    while (missing.length) {
      const g = missing.shift();
      const cl = await coreLine(g.id).catch(() => null);
      if (cl) { g.line = cl.line; g.spread = cl.spread; g.lineProvider = cl.provider; ok++; }
      process.stdout.write(`\rLíneas completadas ${ok} de ${++n}   `);
      await sleep(100);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  fs.writeFileSync(OUT, games.map(g => JSON.stringify(g)).join('\n') + '\n');
  console.log(`\nListo: ${ok} líneas añadidas.`);
}

async function main() {
  if (process.argv.includes('--backfill-lines')) return backfillLines();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const done = new Set();
  if (fs.existsSync(OUT)) {
    for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
      if (line.trim()) done.add(JSON.parse(line).id);
    }
  }
  console.log(`Ya guardados: ${done.size}`);

  const queue = [];
  for (let d = new Date(from + 'T12:00:00Z'); d <= new Date(to + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
    const sb = await getJSON(`${BASE}/scoreboard?dates=${ymd(d)}`);
    for (const ev of sb.events || []) {
      const type = ev.season && ev.season.type;
      if (ev.status.type.name === 'STATUS_FINAL' && (type === 2 || type === 3) && !done.has(ev.id)) queue.push(ev);
    }
    process.stdout.write(`\rCalendario ${d.toISOString().slice(0, 10)} · pendientes ${queue.length}   `);
  }
  console.log();

  let ok = 0, fail = 0;
  const out = fs.createWriteStream(OUT, { flags: 'a' });
  async function worker() {
    while (queue.length) {
      const ev = queue.shift();
      try {
        const sum = await getJSON(`${BASE}/summary?event=${ev.id}`);
        const g = trim(ev, sum);
        if (g.line === null) {
          const cl = await coreLine(ev.id).catch(() => null);
          if (cl) { g.line = cl.line; g.spread = cl.spread; g.lineProvider = cl.provider; }
        }
        if (g.timeline.length > 20) { out.write(JSON.stringify(g) + '\n'); ok++; } else fail++;
      } catch (e) {
        fail++;
      }
      process.stdout.write(`\rDescargados ${ok} · fallidos ${fail} · quedan ${queue.length}   `);
      await sleep(150);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  out.end();
  console.log(`\nListo: ${ok} nuevos, ${fail} fallidos. Archivo: ${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });
