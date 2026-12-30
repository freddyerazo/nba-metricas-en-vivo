/*
 * Registra, durante los partidos de hoy, el marcador y la línea en vivo de
 * ESPN cada minuto en data/live_snapshots.jsonl. Al terminar cada partido
 * guarda su total final. Se detiene solo cuando no quedan partidos por jugar.
 *
 * ESPN no conserva el historial de la línea en vivo, así que la única forma
 * de evaluarla es grabarla mientras ocurre.
 *
 *   node tools/record-live.js            (dejar corriendo durante la jornada)
 *   node tools/evaluate-live.js          (comparar cuando haya suficientes partidos)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require('../js/metrics.js');

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const CORE = 'https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba';
const OUT = path.join(__dirname, '..', 'data', 'live_snapshots.jsonl');
const LOG = path.join(__dirname, '..', 'data', 'logs', 'record-live.log');
const INTERVAL_MS = 60 * 1000;          // con partidos en juego
const IDLE_MS = 5 * 60 * 1000;          // esperando a que empiece alguno

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Escribe en consola y en data/logs/record-live.log (útil cuando lo lanza el Programador de tareas)
const log = msg => {
  const line = new Date().toLocaleString('es-EC') + '  ' + msg;
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch (e) { /* sin log en disco */ }
};

async function getJSON(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
  return r.json();
}

function write(rec) {
  fs.appendFileSync(OUT, JSON.stringify(rec) + '\n');
}

/*
 * Exporta el historial de la línea en vivo a data/live-lines.js para que el
 * gráfico de la página lo cargue (el navegador no puede leer el .jsonl
 * abriendo el HTML con doble clic, pero sí un <script>).
 * Formato: { idPartido: [[segundo de juego, línea], ...] } con cada cambio y,
 * al final, la última vez que se observó (para no dibujar donde no hay datos).
 */
const LINES_JS = path.join(__dirname, '..', 'data', 'live-lines.js');
function exportLiveLines() {
  if (!fs.existsSync(OUT)) return 0;
  const byGame = {}, lastSeen = {};
  for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.type !== 'snap' || !Number.isFinite(r.liveLine)) continue;
    const h = byGame[r.id] || (byGame[r.id] = []);
    const last = h[h.length - 1];
    if (last && r.elapsedSec < last[0]) continue;
    lastSeen[r.id] = [Math.round(r.elapsedSec), r.liveLine];
    if (last && last[1] === r.liveLine) continue;
    h.push([Math.round(r.elapsedSec), r.liveLine]);
  }
  for (const id of Object.keys(byGame)) {
    const h = byGame[id], end = lastSeen[id], last = h[h.length - 1];
    if (end && end[0] > last[0]) h.push(end);
  }
  fs.writeFileSync(LINES_JS, '// Generado por tools/record-live.js — no editar a mano.\nwindow.NBALiveLines = ' + JSON.stringify(byGame) + ';\n');
  return Object.keys(byGame).length;
}

// Partidos que ya tienen el final guardado (por si se reinicia el registrador).
function finalsSaved() {
  const s = new Set();
  if (!fs.existsSync(OUT)) return s;
  for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.type === 'final') s.add(r.id);
  }
  return s;
}

/*
 * Jornada que hay que grabar, como AAAAMMDD en hora del Este de EE. UU. (la que
 * usa ESPN). Se resta 6 h para que los partidos que acaban pasada la
 * medianoche sigan perteneciendo a su jornada.
 * Antes se pedía /scoreboard sin fecha: a las 11:00 ESPN aún devolvía la
 * jornada anterior (toda terminada) y el registrador se cerraba sin grabar
 * nada (22-nov y 30-nov-2026).
 */
function slateDate(now = new Date()) {
  const d = new Date(now.getTime() - 6 * 3600 * 1000);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}`;
}

/*
 * Sube los datos al Worker de Cloudflare (tools/cloud-sync.js) para que la
 * página publicada los lea en cualquier dispositivo. Si falla, se anota una
 * vez y se reintenta en el siguiente minuto; nunca detiene la grabación.
 */
const cloud = require('./cloud-sync.js');
let cloudFailing = false;
async function cloudPush(key) {
  if (!cloud.localConfig()) return;
  try {
    await cloud.push(key);
    if (cloudFailing) { log('Subida a Cloudflare restablecida.'); cloudFailing = false; }
  } catch (e) {
    if (!cloudFailing) log(`No se pudo subir ${key} a Cloudflare: ${e.message} (se reintenta)`);
    cloudFailing = true;
  }
}

async function tick(state) {
  const day = slateDate();
  // Cada proceso graba una sola jornada. Si cambió (p. ej. el PC estuvo
  // suspendido toda la noche), se cierra y la tarea lanza uno nuevo; antes
  // seguía con la jornada siguiente y se solapaba con el de las 11:00
  // (instantáneas duplicadas el 21 y 22-dic-2026).
  if (state.day && state.day !== day) return { rollover: true };
  const sb = await getJSON(`${BASE}/scoreboard?dates=${day}`);
  if (state.day !== day) { state.day = day; log(`Jornada ${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}: ${(sb.events || []).length} partido(s).`); }
  // Minutos hasta el próximo partido por empezar (para no dejar que el PC se suspenda justo antes)
  let nextStartMin = Infinity;
  const events = sb.events || [];
  let pending = 0, live = 0;

  for (const ev of events) {
    const comp = ev.competitions[0];
    const away = comp.competitors.find(c => c.homeAway === 'away');
    const home = comp.competitors.find(c => c.homeAway === 'home');
    const st = ev.status.type.state;
    const label = `${away.team.abbreviation}@${home.team.abbreviation}`;

    if (st === 'pre') {
      pending++;
      const t = Date.parse(ev.date);
      if (Number.isFinite(t)) nextStartMin = Math.min(nextStartMin, (t - Date.now()) / 60000);
      continue;
    }

    if (st === 'post') {
      if (state.seen.has(ev.id) && !state.finals.has(ev.id)) {
        write({ type: 'final', id: ev.id, total: Number(away.score) + Number(home.score), periods: ev.status.period });
        state.finals.add(ev.id);
        log(`${label} final ${away.score}-${home.score}`);
      }
      continue;
    }

    // En juego
    pending++;
    live++;
    state.seen.add(ev.id);
    // La jugada a jugada corrige el reloj cuando ESPN lo deja atascado en 0.0
    let plays = null;
    try { plays = (await getJSON(`${BASE}/summary?event=${ev.id}`)).plays; } catch (e) { /* sin jugadas este minuto */ }
    const clock = M.gameClock(ev.status, plays);
    let odds = { pre: null, live: null };
    try { odds = M.parseCoreOdds(await getJSON(`${CORE}/events/${ev.id}/competitions/${ev.id}/odds`)); } catch (e) { /* sin cuotas este minuto */ }
    const sbOdds = comp.odds && comp.odds[0];
    const preLine = odds.pre ? odds.pre.line : (sbOdds && Number.isFinite(sbOdds.overUnder) ? sbOdds.overUnder : null);

    const snap = {
      type: 'snap', id: ev.id, ts: new Date().toISOString(),
      // Con ?dates= ESPN no siempre envía day.date
      date: (sb.day && sb.day.date) || `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`,
      away: away.team.abbreviation, home: home.team.abbreviation,
      period: clock.period, statusName: clock.name, elapsedSec: clock.elapsedSec, remainingSec: clock.remainingSec,
      clockCorrected: clock.clockCorrected || undefined,
      aPts: Number(away.score) || 0, hPts: Number(home.score) || 0,
      preLine, liveLine: odds.live ? odds.live.line : null, provider: odds.live ? odds.live.provider : null
    };
    write(snap);
    const shownClock = clock.clockCorrected
      ? `${Math.floor((M.periodLengthSec(clock.period) - clock.periodElapsedSec) / 60)}:${String(Math.round((M.periodLengthSec(clock.period) - clock.periodElapsedSec) % 60)).padStart(2, '0')} (corregido; ESPN da ${ev.status.displayClock})`
      : ev.status.displayClock;
    log(`${label} ${M.periodLabel(clock.period - 1)} ${shownClock}  ${snap.aPts}-${snap.hPts}  línea previa ${preLine ?? '–'} · en vivo ${snap.liveLine ?? '–'}`);
  }
  if (live > 0) { exportLiveLines(); await cloudPush('live-lines'); }
  return { pending, live, total: events.length, nextStartMin };
}

/*
 * Evita que Windows entre en suspensión mientras hay partidos EN JUEGO (el
 * 22-oct-2026 el PC se suspendió en el descanso de DEN–OKC y se perdió la
 * segunda mitad). Un proceso PowerShell auxiliar pide "sistema requerido"
 * con SetThreadExecutionState; al terminarlo, Windows vuelve a su
 * comportamiento normal. No impide la suspensión al cerrar la tapa.
 */
let awake = null;
function keepAwake(on) {
  if (process.platform !== 'win32') return;
  if (on && !awake) {
    const ps = "Add-Type -Name P -Namespace W -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);';" +
      '[W.P]::SetThreadExecutionState([uint32]2147483649) | Out-Null; while ($true) { Start-Sleep -Seconds 60 }';
    awake = require('child_process').spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true });
    awake.on('exit', () => { awake = null; });
    log('Partidos en juego o a punto de empezar: se impide la suspensión del PC.');
  } else if (!on && awake) {
    awake.kill();
    awake = null;
    log('Sin partidos en juego ni por empezar: el PC puede suspenderse otra vez.');
  }
}
process.on('exit', () => { if (awake) awake.kill(); });

async function main() {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  if (process.argv.includes('--export-lines')) {
    console.log(`Exportados ${exportLiveLines()} partidos a ${LINES_JS}`);
    return;
  }
  // Marca de jornada terminada: la tarea se relanza cada 30 min y, si la
  // jornada ya se cerró, sale sin escribir nada en el log.
  const doneMark = day => path.join(path.dirname(LOG), `.jornada-terminada-${day}`);
  if (fs.existsSync(doneMark(slateDate()))) return;
  // Una sola instancia: si otro registrador vivo tiene el candado, salir sin más.
  const LOCK = path.join(path.dirname(LOG), 'record-live.lock');
  try {
    const pid = Number(fs.readFileSync(LOCK, 'utf8'));
    // Más de 20 h: candado huérfano (Windows reutiliza los PID). process.kill(pid, 0) falla si ese proceso ya no existe.
    const fresh = Date.now() - fs.statSync(LOCK).mtimeMs < 20 * 3600000;
    if (pid && pid !== process.pid && fresh) { process.kill(pid, 0); return; }
  } catch (e) { /* sin candado o candado huérfano */ }
  fs.writeFileSync(LOCK, String(process.pid));
  process.on('exit', () => {
    try { if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.unlinkSync(LOCK); } catch (e) { /* ya no está */ }
  });
  const state = { seen: new Set(), finals: finalsSaved() };
  log(`Registrando en ${OUT}`);
  for (;;) {
    let res;
    try {
      res = await tick(state);
    } catch (e) {
      log('Error: ' + e.message + ' (reintento en 1 min)');
      await sleep(INTERVAL_MS);
      continue;
    }
    if (res.rollover) { log(`Cambió la jornada (${state.day} → ${slateDate()}): se cierra este registrador.`); fs.writeFileSync(doneMark(state.day), ''); break; }
    // También 45 min antes del primer partido: si el PC se suspende esperando, no graba el inicio.
    keepAwake(res.live > 0 || res.nextStartMin <= 45);
    if (res.total === 0) { log('No hay partidos hoy.'); fs.writeFileSync(doneMark(state.day), ''); break; }
    if (res.pending === 0) { log('Todos los partidos de hoy terminaron.'); fs.writeFileSync(doneMark(state.day), ''); break; }
    if (res.live === 0 && !state.waitingLogged) { log(`Esperando el inicio de ${res.pending} partido(s)…`); state.waitingLogged = true; }
    if (res.live > 0) state.waitingLogged = false;
    await sleep(res.live > 0 ? INTERVAL_MS : IDLE_MS);
  }
  keepAwake(false);
  exportLiveLines();
  await cloudPush('live-lines');
  // Al cerrar la jornada: actualizar el panel de rendimiento con toda la temporada.
  // La tarea se relanza cada 30 min por si el proceso muere; para no repetirlo en
  // cada relanzamiento, solo se hace si esta ejecución grabó partidos o si
  // performance.js tiene más de 12 h.
  const PERF = path.join(__dirname, '..', 'data', 'performance.js');
  const perfAgeH = fs.existsSync(PERF) ? (Date.now() - fs.statSync(PERF).mtimeMs) / 3600000 : Infinity;
  if (state.seen.size === 0 && perfAgeH < 12) return;
  try {
    const seasonStart = '2026-10-20';  // noche inaugural 2026-27
    const day = slateDate();
    const r = require('child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, 'build-performance.js'), seasonStart, `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`],
      { encoding: 'utf8', timeout: 15 * 60000 }
    );
    const out = (r.stdout || '').trim().split('\n').pop();
    if (r.status === 0 && /^Escrito /.test(out)) { log('Rendimiento actualizado: ' + out); await cloudPush('performance'); }
    else log('No se pudo actualizar el rendimiento: ' + (r.error ? r.error.message : (r.stderr || out || 'sin salida').trim().split('\n').pop()));
  } catch (e) { log('No se pudo actualizar el rendimiento: ' + e.message); }
}

main();
