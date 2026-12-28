// Ejecutar con:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/metrics.js');

const close = (actual, expected, tol = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tol, `esperado ${expected}, obtenido ${actual}`);

const live = (period, extra) => Object.assign({ period, type: { state: 'in', name: 'STATUS_IN_PROGRESS' } }, extra);

test('parseClock acepta todos los formatos de ESPN', () => {
  assert.equal(M.parseClock('11:32'), 692);
  assert.equal(M.parseClock('0:05'), 5);
  close(M.parseClock('45.2'), 45.2);
  assert.equal(M.parseClock('0.0'), 0);
  assert.equal(M.parseClock(''), null);
  assert.equal(M.parseClock(undefined), null);
});

test('descanso: 24 min jugados y 24 restantes (el original calculaba 12)', () => {
  const c = M.gameClock({ clock: 0, displayClock: '0.0', period: 2, type: { state: 'in', name: 'STATUS_HALFTIME' } });
  assert.equal(c.elapsedSec, 1440);
  assert.equal(c.remainingSec, 1440);
});

test('último minuto con reloj "SS.s" y sin campo numérico', () => {
  const c = M.gameClock(live(4, { displayClock: '45.2' }));
  close(c.elapsedSec, 2160 + 720 - 45.2);
  close(c.remainingSec, 45.2);
});

test('prórrogas de 5 minutos', () => {
  const c = M.gameClock(live(5, { clock: 120, displayClock: '2:00' }));
  assert.equal(c.elapsedSec, 2880 + 180);
  assert.equal(c.remainingSec, 120);
  assert.equal(c.scheduledSec, 3180);
  const f = M.gameClock({ period: 6, type: { state: 'post' } });
  assert.equal(f.elapsedSec, 2880 + 600);
  assert.equal(M.periodLabel(4), 'OT');
  assert.equal(M.periodLabel(5), 'OT2');
});

test('reloj atascado en 0.0 con el partido en juego (DEN–OKC, 22-oct-2026)', () => {
  const stuck = { clock: 0, displayClock: '0.0', period: 2, type: { state: 'in', name: 'STATUS_IN_PROGRESS' } };
  const play = (period, clk) => ({ period: { number: period }, clock: { displayValue: clk } });
  // Última jugada en el Q2 a 10:45 → se usa ese reloj
  const c1 = M.gameClock(stuck, [play(1, '0.0'), play(2, '10:45')]);
  assert.equal(c1.elapsedSec, 720 + 75);
  assert.ok(c1.clockCorrected);
  // Aún sin jugadas del Q2 → el periodo acaba de empezar
  assert.equal(M.gameClock(stuck, [play(1, '0.0')]).elapsedSec, 720);
  assert.equal(M.gameClock(stuck).elapsedSec, 720);
  // Un 0.0 legítimo (fin de periodo) no se toca
  const end = M.gameClock(Object.assign({}, stuck, { type: { state: 'in', name: 'STATUS_END_PERIOD' } }), [play(2, '0.0')]);
  assert.equal(end.elapsedSec, 1440);
  assert.ok(!end.clockCorrected);
  // Con reloj normal no se usa la jugada
  assert.equal(M.gameClock(Object.assign({}, stuck, { clock: 300 }), [play(2, '10:45')]).elapsedSec, 720 + 420);
});

test('partido sin empezar', () => {
  const c = M.gameClock({ period: 0, type: { state: 'pre' } });
  assert.equal(c.elapsedSec, 0);
  assert.equal(M.perMinute(0, c.elapsedSec), null);
});

// ── Datos reales: CLE @ PHI, descanso, 69-45 (22-oct-2026) ──────────────
const summary = require('./fixtures/summary_halftime.json');
const box = {};
summary.boxscore.teams.forEach(t => { box[t.homeAway] = M.parseTeamBox(t.statistics); });

test('parseTeamBox lee las estadísticas combinadas "25-49"', () => {
  assert.deepEqual(box.away, { fgm: 25, fga: 49, fg3m: 5, fg3a: 15, ftm: 14, fta: 17, oreb: 8, dreb: 18, tov: 6 });
  assert.equal(box.home.tov, 15); // 14 de jugadores + 1 de equipo
});

test('posesiones y pace con la fórmula de Basketball-Reference', () => {
  close(M.teamPossessions(box.away, box.home), 53.24, 0.01);
  close(M.teamPossessions(box.home, box.away), 56.15, 0.01);
  const poss = M.gamePossessions(box.away, box.home);
  close(poss, 54.70, 0.01);
  close(poss / 24 * 48, 109.39, 0.02);
});

test('true shooting y puntos esperados', () => {
  close(M.trueShooting(69, box.away), 69 / (2 * (49 + 0.44 * 17)), 1e-9);
  // 34 dobles × .54 × 2 + 15 triples × .36 × 3 + 17 TL × .78
  close(M.expectedPoints(box.away, { fg2: 0.54, fg3: 0.36, ft: 0.78 }), 34 * 1.08 + 15 * 1.08 + 17 * 0.78, 1e-9);
  // Por defecto, los porcentajes medidos en 2026-27
  close(M.expectedPoints(box.away), 34 * 0.539 * 2 + 15 * 0.356 * 3 + 17 * 0.779, 1e-9);
});

// Parámetros fijos para que las pruebas no dependan de js/calibration.js
const FIXED = { priorWeightMin: 12, sigma: { a: 18, b: 0 }, endgame: null, interval: { q68: 1, q90: 1.645, over: 1 }, rangeTable: null };

test('proyección en el descanso con línea 237.5', () => {
  const p = M.projectTotal({ points: 114, elapsedSec: 1440, remainingSec: 1440, line: 237.5, config: FIXED });
  close(p.linear, 228);
  close(p.liveWeight, 2 / 3, 1e-9);
  const blended = (2 / 3) * 4.75 + (1 / 3) * (237.5 / 48);
  close(p.adjusted, 114 + 24 * blended);
  close(p.sigma, 18 * Math.sqrt(0.5));
  assert.equal(p.priorSource, 'line');
});

test('proyección sin línea usa la media de liga; al inicio no hay lineal', () => {
  const p = M.projectTotal({ points: 0, elapsedSec: 0, remainingSec: 2880, config: FIXED });
  assert.equal(p.linear, null);
  close(p.adjusted, M.CONFIG.leagueAvgTotal);
  assert.equal(p.priorSource, 'league');
});

test('ajuste de final de partido: interpola por minuto y elige la franja de diferencia', () => {
  const eg = { marginBuckets: [[0, 3], [4, 99]], byMinute: { 44: [2, 0], 46: [4, 1] } };
  assert.equal(M.endgameAdjust(eg, 10, 2), 0);   // minuto 38: antes de la tabla
  assert.equal(M.endgameAdjust(eg, 4, 2), 2);    // minuto 44
  close(M.endgameAdjust(eg, 3, 2), 3);           // minuto 45: interpolado
  close(M.endgameAdjust(eg, 3, 8), 0.5);
  assert.equal(M.endgameAdjust(eg, 1, 1), 4);    // después del último minuto
  assert.equal(M.endgameAdjust(null, 1, 1), 0);
  const p = M.projectTotal({ points: 200, elapsedSec: 45 * 60, remainingSec: 180, line: 220, margin: 2,
    config: Object.assign({}, FIXED, { endgame: eg, sigma: { a: 10, b: 3 } }) });
  assert.equal(p.endgame, 3);
  close(p.sigma, Math.sqrt(100 * 3 / 48 + 9));
});

test('sin peso del ritmo en vivo (K = null) se proyecta al ritmo de la línea', () => {
  const p = M.projectTotal({ points: 150, elapsedSec: 30 * 60, remainingSec: 18 * 60, line: 240,
    config: Object.assign({}, FIXED, { priorWeightMin: null }) });
  assert.equal(p.liveWeight, 0);
  close(p.adjusted, 150 + 18 * 5);
});

test('P(Over): 50 % si la proyección coincide con la línea, y simétrica', () => {
  close(M.normCdf(0), 0.5, 1e-7);
  close(M.normCdf(1), 0.8413, 1e-4);
  close(M.normCdf(-1.645), 0.05, 1e-3);
  const base = { elapsedSec: 24 * 60, remainingSec: 24 * 60, config: Object.assign({}, FIXED, { priorWeightMin: null }) };
  const even = M.projectTotal(Object.assign({ points: 115, line: 230 }, base));
  close(even.pOver, 0.5, 1e-7);
  const up = M.projectTotal(Object.assign({ points: 125, line: 230 }, base));
  const down = M.projectTotal(Object.assign({ points: 105, line: 230 }, base));
  close(up.pOver + down.pOver, 1, 1e-7);
  assert.ok(up.pOver > 0.7);
  assert.equal(M.projectTotal(Object.assign({ points: 115 }, base)).pOver, null);
});

test('ritmo reciente a partir de la jugada a jugada', () => {
  const r = M.recentRate(summary.plays, 1440, 114, 6);
  // Marcador en el último registro antes de Q2 6:00 (elapsed 1080 s)
  let before = 0;
  for (const p of summary.plays) {
    const t = M.playElapsedSec(p);
    if (t > 1080) break;
    before = p.awayScore + p.homeScore;
  }
  assert.equal(r.points, 114 - before);
  assert.equal(r.spanSec, 360);
  close(r.rate, (114 - before) / 6);
});

test('desglose por periodo usa los segundos reales del periodo en curso', () => {
  const clock = M.gameClock(live(3, { clock: 480 })); // Q3, quedan 8:00
  const rows = M.periodBreakdown([35, 34, 10], [18, 27, 8], clock);
  close(rows[0].ppm, 53 / 12);
  assert.equal(rows[2].seconds, 240);
  close(rows[2].ppm, 18 / 4);
  assert.ok(rows[2].isCurrent);
  const h = M.halves(rows);
  assert.equal(h[0].points, 114);
  assert.equal(h[1].seconds, 240);
});

test('en el descanso ningún periodo figura como en curso', () => {
  const clock = M.gameClock({ clock: 0, period: 2, type: { state: 'in', name: 'STATUS_HALFTIME' } });
  const rows = M.periodBreakdown([35, 34], [18, 27], clock);
  assert.ok(rows.every(r => !r.isCurrent));
  assert.equal(rows[1].seconds, 720);
});

test('parseCoreOdds separa línea previa y en vivo', () => {
  const o = M.parseCoreOdds({ items: [
    { provider: { name: 'DraftKings' }, overUnder: 237.5 },
    { provider: { name: 'DraftKings - Live Odds' }, overUnder: 238.5 }
  ] });
  assert.deepEqual(o.pre, { line: 237.5, provider: 'DraftKings' });
  assert.deepEqual(o.live, { line: 238.5, provider: 'DraftKings' });
  assert.deepEqual(M.parseCoreOdds({}), { pre: null, live: null });
});

test('probOver con otra línea coincide con pOver de la propia línea', () => {
  const cfg = Object.assign({}, FIXED, { priorWeightMin: null });
  const p = M.projectTotal({ points: 120, elapsedSec: 1500, remainingSec: 1380, line: 232, config: cfg });
  close(M.probOver(p, 232, cfg), p.pOver, 1e-12);
  assert.ok(M.probOver(p, 250, cfg) < p.pOver);
  assert.equal(M.probOver(p, undefined, cfg), null);
});

// Distribución de juguete: en lo que queda se anotan 0, 2 o 4 puntos (1/3 cada uno)
const TOY = { step: 10, groups: { q13: { byRem: {} }, q4: { byRem: {} } } };
for (let r = 10; r <= 720; r += 10) {
  const cell = { t: [1, 0, 1, 0, 1], m: [2, 1, 0, 0, 0], d: { off: -2, c: [1, 1, 1, 1, 1] } };
  TOY.groups.q13.byRem[r] = cell; TOY.groups.q4.byRem[r] = cell;
}

test('quarterState: cuarto en curso, pausa y prórroga', () => {
  const inQ3 = M.quarterState(M.gameClock(live(3, { clock: 104 })), [35, 34, 15], [18, 27, 37]);
  assert.deepEqual(inQ3, { quarter: 3, group: 'q13', remSec: 104, aPts: 15, hPts: 37 });
  const br = M.quarterState(M.gameClock({ clock: 0, period: 3, type: { state: 'in', name: 'STATUS_END_PERIOD' } }), [1, 2, 3], [1, 2, 3]);
  assert.deepEqual(br, { quarter: 4, group: 'q4', remSec: 720, aPts: 0, hPts: 0 });
  assert.equal(M.quarterState(M.gameClock(live(5, { clock: 200 })), [], []), null);
  assert.equal(M.quarterState(M.gameClock({ period: 0, type: { state: 'pre' } }), [], []), null);
});

test('quarterMarket: total, equipo, hándicap y empates', () => {
  const st = { group: 'q13', remSec: 100, aPts: 15, hPts: 37 }; // total 52
  close(M.quarterMarket(TOY, st, { type: 'total', line: 53.5 }).pOver, 2 / 3);   // 54 o 56
  const push = M.quarterMarket(TOY, st, { type: 'total', line: 54 });
  close(push.pOver, 1 / 3); close(push.pPush, 1 / 3); close(push.pUnder, 1 / 3);
  close(M.quarterMarket(TOY, st, { type: 'home', line: 37.5 }).pOver, 1 / 3);   // 37 + {0,0,1}
  // diferencia actual +22; final ∈ {20..24}; local −21.5 cubre si final ≥ 22
  close(M.quarterMarket(TOY, st, { type: 'spread', line: -21.5 }).pOver, 3 / 5);
  // cuarto terminado: resultado seguro
  assert.equal(M.quarterMarket(TOY, Object.assign({}, st, { remSec: 0 }), { type: 'total', line: 51.5 }).pOver, 1);
});

test('contexto del partido desplaza la distribución del cuarto', () => {
  const s = M.quarterShifts(720, 241.2, -6, 231.2); // 1/4 de partido
  close(s.shiftTotal, 2.5); close(s.shiftDiff, 1.5);
  const st = { group: 'q13', remSec: 100, aPts: 15, hPts: 37 };
  // total actual 52, +{0,2,4}; desplazamiento entero +2 → {54,56,58}
  close(M.quarterMarket(TOY, Object.assign({ shiftTotal: 2 }, st), { type: 'total', line: 55.5 }).pOver, 2 / 3);
  // desplazamiento 0.5 → mitad entre sin desplazar ({52,54,56}: 1/3 sobre 54.5) y +1 ({53,55,57}: 2/3)
  close(M.quarterMarket(TOY, Object.assign({ shiftTotal: 0.5 }, st), { type: 'total', line: 54.5 }).pOver, 0.5);
  // hándicap: diferencia actual 22, +{−2..2}, desplazada +1 → {21..25}; −21.5 cubre con 22..25
  close(M.quarterMarket(TOY, Object.assign({ shiftDiff: 1 }, st), { type: 'spread', line: -21.5 }).pOver, 4 / 5);
});

test('periodProjections: cuartos jugados, en curso y por jugar; mitades = suma', () => {
  // Con TOY, en cualquier tramo se anotan 0, 2 o 4 en total (media 2) y 0,0,1 por equipo
  const clock = M.gameClock(live(3, { clock: 300 })); // Q3, quedan 5:00
  const pp = M.periodProjections(TOY, { clock, awayLs: [30, 25, 10], homeLs: [28, 27, 12], line: null, spread: null });
  assert.deepEqual(pp.quarters.map(q => q.status), ['final', 'final', 'live', 'future']);
  assert.equal(pp.quarters[0].total.mean, 58);
  close(pp.quarters[2].total.mean, 22 + 2);           // lleva 22 en el Q3 + lo que falta
  close(pp.quarters[3].total.mean, 2);                // cuarto completo por jugar
  close(pp.halves[0].total.mean, 110);                // H1 cerrado: 58 + 52
  assert.equal(pp.halves[0].status, 'final');
  close(pp.halves[1].total.mean, 24 + 2);             // H2 = Q3 + Q4
  assert.equal(pp.halves[1].status, 'live');
  close(pp.quarters[3].home.mean, 1 / 3);
  assert.ok(pp.quarters[2].total.lo <= pp.quarters[2].total.mean && pp.quarters[2].total.mean <= pp.quarters[2].total.hi);
  // Antes del partido todo está por jugar
  const pre = M.periodProjections(TOY, { clock: M.gameClock({ period: 0, type: { state: 'pre' } }), awayLs: [], homeLs: [] });
  assert.ok(pre.quarters.every(q => q.status === 'future'));
});

test('cuotas: margen de la casa y valor esperado', () => {
  const f = M.fairFromOdds(1.72, 1.97);
  close(f.margin, 1 / 1.72 + 1 / 1.97 - 1, 1e-12);
  close(f.p1 + f.p2, 1, 1e-12);
  close(M.expectedValue(0.6, 0, 2.0), 0.2, 1e-12);
  close(M.expectedValue(0.4, 0.2, 2.0), 0, 1e-12);   // la devolución recupera la apuesta
  assert.equal(M.expectedValue(0.5, 0, 1), null);
});

test('projectionTimeline reconstruye la proyección minuto a minuto', () => {
  const cfg = Object.assign({}, FIXED, { priorWeightMin: null });
  const tl = M.projectionTimeline(summary.plays, { line: 237.5, stepSec: 60, untilSec: 1440, config: cfg });
  assert.equal(tl.length, 24);
  const last = tl[tl.length - 1];
  assert.equal(last.t, 1440);
  assert.equal(last.pts, 114);                       // descanso CLE–PHI: 69-45
  close(last.proj, 114 + 24 * 237.5 / 48);
  assert.ok(tl.every((p, i) => i === 0 || p.t > tl[i - 1].t));
  // Partido terminado: el último punto es el total, sin rango ni ajuste final
  const eg = { marginBuckets: [[0, 99]], byMinute: { 44: [5], 47: [5] } };
  const fin = M.projectionTimeline(summary.plays, { line: 237.5, stepSec: 600, untilSec: 1440, final: true, config: Object.assign({}, cfg, { endgame: eg }) });
  const end = fin[fin.length - 1];
  assert.deepEqual([end.proj, end.low, end.high90, end.pOver], [114, 114, 114, 0]);
  // Sin tiempo restante, projectTotal no suma el ajuste de final
  assert.equal(M.projectTotal({ points: 200, elapsedSec: 2880, remainingSec: 0, line: 220, margin: 1, config: Object.assign({}, cfg, { endgame: eg }) }).adjusted, 200);
  // Prórroga: quedan los segundos de la prórroga en curso
  assert.equal(M.remainingAtSec(2880 + 100), 200);
  assert.equal(M.remainingAtSec(1000), 1880);
});

test('refreshDelay: ritmo de actualización según el estado de los partidos', () => {
  const now = Date.parse('2026-10-23T23:00:00Z');
  const e = (state, date) => ({ date, status: { type: { state } } });
  assert.equal(M.refreshDelay([e('post', '2026-10-23T20:00Z'), e('in', '2026-10-23T22:30Z')], now), 5000);
  assert.equal(M.refreshDelay([e('pre', '2026-10-23T23:05Z')], now), 30000);           // empieza en 5 min
  assert.equal(M.refreshDelay([e('pre', '2026-10-23T22:55Z')], now), 30000);           // ya debería haber empezado
  assert.equal(M.refreshDelay([e('pre', '2026-10-23T23:10Z')], now), 30000);           // justo 10 min
  assert.equal(M.refreshDelay([e('pre', '2026-10-23T23:20Z')], now), 300000);          // en 20 min → cada 5 min
  assert.equal(M.refreshDelay([e('post', '2026-10-23T20:00Z')], now), 300000);
  assert.equal(M.refreshDelay([], now), 300000);
});

test('consistentLinescores: el cuarto en curso cuadra con el marcador', () => {
  assert.deepEqual(M.consistentLinescores([17, 44, 3], 66, 3), [17, 44, 5]);   // parcial atrasado
  assert.deepEqual(M.consistentLinescores([17, 44], 63, 3), [17, 44, 2]);      // falta el parcial del Q3
  assert.deepEqual(M.consistentLinescores([17, 44, 3], 64, 3), [17, 44, 3]);   // ya cuadra
  assert.deepEqual(M.consistentLinescores([17, 44, 3], 60, 3), [17, 44, 3]);   // total imposible: no se toca
  assert.deepEqual(M.consistentLinescores([], 0, 0), []);
});

test('winProbability: margen, tiempo y spread', () => {
  const cfg = { k: 1, a: 14, b: 4, kWin: 1, pScale: 1 };
  close(M.winProbability({ margin: 0, remainingSec: 2880, spread: null, config: cfg }).pHome, 0.5, 1e-9);
  // Local favorito por 6 al inicio: más del 50 %, y cubrir el spread es 50/50
  const fav = M.winProbability({ margin: 0, remainingSec: 2880, spread: -6, config: cfg });
  assert.ok(fav.pHome > 0.6 && fav.pHome < 0.75);
  close(fav.pHomeCover, 0.5, 1e-9);
  close(fav.mean, 6, 1e-9);
  // Final con +10: prácticamente seguro; el rango 80 % se estrecha
  const end = M.winProbability({ margin: 10, remainingSec: 0, spread: -6, config: cfg });
  assert.ok(end.pHome > 0.99);
  close(end.hi - end.lo, 2 * 1.2816 * 4, 1e-6);
  assert.ok(Math.abs(end.pHome + end.pAway - 1) < 1e-12);
  // Cubrir el spread usa el modelo del margen aunque kWin sea distinto: 50 % al inicio
  close(M.winProbability({ margin: 0, remainingSec: 2880, spread: -6, config: { k: 1, a: 14, b: 4, kWin: 1.5, pScale: 1.2 } }).pHomeCover, 0.5, 1e-9);
});

test('settleSignal: liquida las señales al terminar el cuarto', () => {
  const sig = { quarter: 3, type: 'total', line: 62.5, o1: 1.72, o2: 1.97, ev1: -0.45, ev2: 0.34 };
  // CLE–PHI 22-oct: Q3 terminó 21–37 (58) → Menos de 62.5 gana
  const r = M.settleSignal(sig, { state: 'in', period: 4, inBreak: false, awayLs: [35, 34, 21, 5], homeLs: [18, 27, 37, 4] });
  assert.deepEqual([r.actual, r.r1, r.r2, r.pick, r.result], [58, 'lose', 'win', 2, 'win']);
  close(r.profit, 0.97, 1e-9);
  // Cuarto aún en juego → sin liquidar
  assert.equal(M.settleSignal(sig, { state: 'in', period: 3, inBreak: false, awayLs: [35, 34, 15], homeLs: [18, 27, 37] }), null);
  // Fin del Q3 (pausa) ya liquida
  assert.ok(M.settleSignal(sig, { state: 'in', period: 3, inBreak: true, awayLs: [35, 34, 21], homeLs: [18, 27, 37] }));
  // Hándicap PHI −21.5: diferencia +16 → no cubre; CLE +21.5 gana
  const sp = M.settleSignal({ quarter: 3, type: 'spread', line: -21.5, o1: 1.83, o2: 1.83, ev1: 0.02, ev2: -0.18 },
    { state: 'post', period: 4, awayLs: [35, 34, 21, 16], homeLs: [18, 27, 37, 32] });
  assert.deepEqual([sp.actual, sp.r1, sp.pick, sp.result, sp.profit], [16, 'lose', 1, 'lose', -1]);
  // Sin valor en ningún lado: se liquida pero no cuenta como apuesta
  const nv = M.settleSignal(Object.assign({}, sig, { ev1: -0.1, ev2: -0.05 }), { state: 'post', period: 4, awayLs: [1, 1, 21, 1], homeLs: [1, 1, 37, 1] });
  assert.deepEqual([nv.pick, nv.result, nv.profit], [null, null, null]);
});

test('nivel de ritmo relativo a la línea del partido', () => {
  assert.equal(M.paceTier(4.4, 237.5), 'low');
  assert.equal(M.paceTier(4.95, 237.5), 'mid');
  assert.equal(M.paceTier(5.3, 237.5), 'high');
});

// ── paceZScore ────────────────────────────────────────────────────────────

const ZSIG = { a: 18, b: 0 };
const ZCFG = { sigma: ZSIG, leagueAvgTotal: 231.2, paceSigma: null };

test('paceZScore: z=0 cuando el partido marcha exactamente al ritmo de la línea', () => {
  // 24 min jugados, ritmo = línea/48 exacto → 0 puntos de desviación
  const line = 240;
  const pts = (line / 48) * 24;
  const r = M.paceZScore({ elapsedSec: 24 * 60, points: pts, line, config: ZCFG });
  close(r.z, 0, 1e-9);
  close(r.pValue, 1, 1e-3);
  assert.equal(r.significant, false);
  assert.equal(r.w, 0);
});

test('paceZScore: z positivo con partido más rápido de lo esperado', () => {
  // 24 min jugados, 20 pts extra → z > 0
  const line = 240;
  const pts = (line / 48) * 24 + 20;
  const r = M.paceZScore({ elapsedSec: 24 * 60, points: pts, line, config: ZCFG });
  assert.ok(r.z > 0);
  close(r.expected, (line / 48) * 24, 1e-9);
  close(r.sigmaObs, 18 * Math.sqrt(0.5), 1e-9);
  close(r.z, 20 / (18 * Math.sqrt(0.5)), 1e-9);
});

test('paceZScore: significant y w > 0 cuando |z| ≥ 2', () => {
  // Construimos exactamente z = 2.5
  const sigma24 = 18 * Math.sqrt(0.5);
  const line = 240;
  const pts = (line / 48) * 24 + 2.5 * sigma24;
  const r = M.paceZScore({ elapsedSec: 24 * 60, points: pts, line, config: ZCFG });
  close(r.z, 2.5, 1e-9);
  assert.equal(r.significant, true);
  assert.ok(r.w > 0 && r.w <= 0.40);
  // w crece linealmente: (2.5 − 2) × 0.20 = 0.10
  close(r.w, 0.10, 1e-9);
  assert.ok(r.pValue < 0.05);
});

test('paceZScore: w máximo 0.40 con z muy extremo', () => {
  const line = 240;
  const pts = (line / 48) * 24 + 100; // z >> 4
  const r = M.paceZScore({ elapsedSec: 24 * 60, points: pts, line, config: ZCFG });
  assert.equal(r.w, 0.40);
});

test('paceZScore: devuelve null con tiempo cero', () => {
  assert.equal(M.paceZScore({ elapsedSec: 0, points: 0, line: 240, config: ZCFG }), null);
});

test('paceZScore: usa la media de liga si no hay línea', () => {
  const r = M.paceZScore({ elapsedSec: 24 * 60, points: 115.6, config: ZCFG });
  close(r.priorTotal, 231.2, 1e-9);
});

test('projectTotal con adaptivePace incluye el z-score en el resultado', () => {
  const cfg = Object.assign({}, FIXED, { priorWeightMin: null, sigma: ZSIG });
  // Partido exactamente al ritmo → w=0, misma proyección que sin adaptivePace
  const line = 240;
  const pts = (line / 48) * 24;
  const p = M.projectTotal({ points: pts, elapsedSec: 24 * 60, remainingSec: 24 * 60, line, adaptivePace: true, config: cfg });
  assert.ok(p.pace !== null);
  close(p.pace.z, 0, 1e-9);
  assert.equal(p.liveWeight, 0);

  // Partido muy rápido (z=3): w > 0, proyección algo más alta que con w=0
  const ptsFast = (line / 48) * 24 + 3 * 18 * Math.sqrt(0.5);
  const pFast = M.projectTotal({ points: ptsFast, elapsedSec: 24 * 60, remainingSec: 24 * 60, line, adaptivePace: true, config: cfg });
  const pSlow = M.projectTotal({ points: ptsFast, elapsedSec: 24 * 60, remainingSec: 24 * 60, line, adaptivePace: false, config: cfg });
  assert.ok(pFast.liveWeight > 0);
  assert.ok(pFast.adjusted > pSlow.adjusted);
});

// ── poissonCdf ──────────────────────────────────────────────────────────────

test('poissonCdf: P(X≤0 | λ=1) = e^-1 ≈ 0.368', () => {
  close(M.poissonCdf(0, 1), Math.exp(-1), 1e-9);
});

test('poissonCdf: P(X≤10 | λ=0.001) ≈ 1', () => {
  close(M.poissonCdf(10, 0.001), 1, 1e-6);
});

test('poissonCdf: λ=0 → 1 para k≥0', () => {
  assert.equal(M.poissonCdf(0, 0), 1);
  assert.equal(M.poissonCdf(5, 0), 1);
});

// ── scoreRunStats ────────────────────────────────────────────────────────────

function makePlay(t, awayScore, homeScore) {
  // Convierte t (segundos desde el inicio) a período y reloj displayValue
  const period = Math.min(4, Math.floor(t / (12 * 60)) + 1);
  const secInPeriod = t - (period - 1) * 12 * 60;
  const rem = 12 * 60 - secInPeriod;
  const mm = Math.floor(rem / 60);
  const ss = rem % 60;
  return {
    awayScore, homeScore,
    period: { number: period },
    clock: { displayValue: `${mm}:${String(ss).padStart(2, '0')}` }
  };
}

test('scoreRunStats: detecta racha activa de visitante', () => {
  // Visitante anota 10-0 en los últimos 2 minutos
  const plays = [
    makePlay(600, 50, 50),
    makePlay(660, 54, 50),
    makePlay(690, 58, 50),
    makePlay(720, 60, 50),
  ];
  const r = M.scoreRunStats({ plays, elapsedSec: 720, priorRate: 220 / 48 });
  assert.ok(r !== null);
  assert.equal(r.awayRun, 10);
  assert.equal(r.homeRun, 0);
  assert.equal(r.leader, 'away');
});

test('scoreRunStats: p-valor pequeño para racha larga', () => {
  // Racha de 15 puntos en 1 minuto → muy improbable
  const plays = [
    makePlay(600, 50, 50),
    makePlay(610, 55, 50),
    makePlay(620, 58, 50),
    makePlay(630, 60, 50),
    makePlay(660, 65, 50),
  ];
  const r = M.scoreRunStats({ plays, elapsedSec: 660, priorRate: 220 / 48 });
  assert.ok(r !== null && r.significant);
  assert.ok(r.pValue < 0.05);
});

test('scoreRunStats: null con menos de 2 jugadas', () => {
  assert.equal(M.scoreRunStats({ plays: [], elapsedSec: 300 }), null);
  assert.equal(M.scoreRunStats({ plays: [makePlay(60, 2, 2)], elapsedSec: 60 }), null);
});

// ── bayesPosteriorRate ───────────────────────────────────────────────────────

const BCFG = { sigma: { a: 17.65, b: 5.68 }, leagueAvgTotal: 231.2, priorWeightMin: null };

test('bayesPosteriorRate: sin tiempo → null', () => {
  assert.equal(M.bayesPosteriorRate({ elapsedSec: 0, points: 0, remainingSec: 1440 }), null);
});

test('bayesPosteriorRate: con pocos datos el prior domina', () => {
  // Solo 1 minuto jugado → posterior cerca del prior
  const r = M.bayesPosteriorRate({ elapsedSec: 60, points: 10, remainingSec: 2820, config: BCFG });
  assert.ok(r !== null);
  assert.ok(r.priorWeight > 0.5, `priorWeight=${r.priorWeight} debe ser > 0.5`);
  close(r.mu0, 231.2 / 48, 0.1);
});

test('bayesPosteriorRate: con muchos datos el prior se diluye', () => {
  // A más tiempo jugado, el prior debería pesar menos que al principio
  const rEarly = M.bayesPosteriorRate({ elapsedSec: 1 * 60, points: 5, remainingSec: 2820, config: BCFG });
  const rLate  = M.bayesPosteriorRate({ elapsedSec: 40 * 60, points: 180, remainingSec: 480, config: BCFG });
  assert.ok(rEarly !== null && rLate !== null);
  assert.ok(rLate.priorWeight < rEarly.priorWeight,
    `priorWeight tarde=${rLate.priorWeight} debe < priorWeight temprano=${rEarly.priorWeight}`);
});

test('bayesPosteriorRate: projTotal razonable', () => {
  // Al ritmo exacto del prior, la proyección debe ser ≈ la línea
  const line = 220;
  const rate = line / 48; // pts/min
  const r = M.bayesPosteriorRate({ elapsedSec: 24 * 60, points: rate * 24, remainingSec: 24 * 60, line, config: BCFG });
  close(r.projTotal, line, 2);
});

// ── conditionalSigma ─────────────────────────────────────────────────────────

test('conditionalSigma: f=1 cuando rem > 10 min', () => {
  const s = M.conditionalSigma(10, 15, 2);
  assert.equal(s, 10);
});

test('conditionalSigma: f=1 cuando margen > 5', () => {
  const s = M.conditionalSigma(10, 5, 8);
  assert.equal(s, 10);
});

test('conditionalSigma: f=1.30 cuando margen=0 y rem=0', () => {
  close(M.conditionalSigma(10, 0, 0), 13.0, 0.01);
});

test('conditionalSigma: f entre 1 y 1.30 en la zona crítica', () => {
  const s = M.conditionalSigma(10, 5, 2);
  assert.ok(s > 10 && s < 13);
});

// ── projectTotal con conditionalSigma ────────────────────────────────────────

test('projectTotal con conditionalSigma amplía el intervalo en partido cerrado', () => {
  const cfg = { sigma: { a: 17.65, b: 5.68 }, leagueAvgTotal: 231.2, priorWeightMin: null };
  const opts = { points: 100, elapsedSec: 38 * 60, remainingSec: 2 * 60, line: 220, margin: 1, config: cfg };
  const pBase = M.projectTotal(Object.assign({}, opts));
  const pCond = M.projectTotal(Object.assign({}, opts, { conditionalSigma: true }));
  assert.ok(pCond.sigma > pBase.sigma, `σ_cond=${pCond.sigma} debe > σ_base=${pBase.sigma}`);
  assert.ok(pCond.high - pCond.low > pBase.high - pBase.low);
});

// ── projectTotal con bayesian: true (fusión) ─────────────────────────────────

test('projectTotal bayesian: incluye bayes y pace en el resultado', () => {
  const cfg = { sigma: { a: 17.65, b: 5.68 }, leagueAvgTotal: 231.2, priorWeightMin: null };
  const p = M.projectTotal({ points: 110, elapsedSec: 24 * 60, remainingSec: 24 * 60, line: 220, config: cfg, bayesian: true, conditionalSigma: true });
  assert.ok(p.bayes !== null, 'debe incluir bayes');
  assert.ok(p.pace !== null, 'debe incluir pace (z-score)');
  assert.ok(Number.isFinite(p.adjusted));
});

test('projectTotal bayesian: al ritmo exacto del prior, adjusted ≈ línea', () => {
  const cfg = { sigma: { a: 17.65, b: 5.68 }, leagueAvgTotal: 231.2, priorWeightMin: null };
  const line = 220, rate = line / 48;
  const p = M.projectTotal({ points: rate * 24, elapsedSec: 24 * 60, remainingSec: 24 * 60, line, config: cfg, bayesian: true });
  close(p.adjusted, line, 2);
});

test('projectTotal bayesian: liveWeight = datos en vivo (1 − priorWeight)', () => {
  const cfg = { sigma: { a: 17.65, b: 5.68 }, leagueAvgTotal: 231.2, priorWeightMin: null };
  const p = M.projectTotal({ points: 90, elapsedSec: 24 * 60, remainingSec: 24 * 60, line: 220, config: cfg, bayesian: true });
  close(p.liveWeight, 1 - p.bayes.priorWeight, 1e-9);
});

test('projectTotal bayesian: partido avanzado tiene menos priorWeight que partido temprano', () => {
  const cfg = { sigma: { a: 17.65, b: 5.68 }, leagueAvgTotal: 231.2, priorWeightMin: null };
  const early = M.projectTotal({ points: 10, elapsedSec: 2 * 60, remainingSec: 46 * 60, line: 230, config: cfg, bayesian: true });
  const late  = M.projectTotal({ points: 185, elapsedSec: 40 * 60, remainingSec: 8 * 60, line: 230, config: cfg, bayesian: true });
  assert.ok(late.bayes.priorWeight < early.bayes.priorWeight,
    `priorWeight tarde=${late.bayes.priorWeight} debe < temprano=${early.bayes.priorWeight}`);
});

// ── Calibración por minuto (dic-2026) ────────────────────────────────────────

// Tabla de juguete: semianchos que crecen con la diferencia y bajan con el tiempo
const TBL = {
  buckets: [[0, 3], [4, 6], [7, 10], [11, 99]],
  s68: Array.from({ length: 48 }, (_, t) => [20 - t / 4, 20 - t / 4, 19 - t / 4, 18 - t / 4]),
  s90: Array.from({ length: 48 }, (_, t) => [34 - t / 2, 34 - t / 2, 33 - t / 2, 32 - t / 2]),
  over: 1.1
};

test('rangeAt: interpola entre minutos y elige el tramo de diferencia', () => {
  // 30 s jugados en el minuto 10 → mitad entre las filas 10 y 11
  const r = M.rangeAt(TBL, 48 - 10.5, 2);
  close(r.s68, 20 - 10.5 / 4, 1e-9);
  close(r.s90, 34 - 10.5 / 2, 1e-9);
  close(r.sOver, r.s68 * 1.1, 1e-9);
  // Diferencia de 12 (negativa también): último tramo
  close(M.rangeAt(TBL, 48 - 10, -12).s68, 18 - 10 / 4, 1e-9);
  // Prórroga con 3 min por jugar → minuto equivalente 45
  close(M.rangeAt(TBL, 3, 0).s68, 20 - 45 / 4, 1e-9);
});

test('projectTotal con rangeTable: rangos y P(Over) salen de la tabla', () => {
  const cfg = { priorWeightMin: null, sigma: { a: 18, b: 0 }, endgame: null, interval: { q68: 1, q90: 1.645, over: 1 }, rangeTable: TBL };
  const p = M.projectTotal({ points: 110, elapsedSec: 1440, remainingSec: 1440, line: 224.5, margin: 5, config: cfg });
  close(p.adjusted, 110 + 24 * 224.5 / 48, 1e-9);
  close(p.high - p.adjusted, 20 - 24 / 4, 1e-9);
  close(p.adjusted - p.low90, 34 - 24 / 2, 1e-9);
  close(p.pOver, 1 - M.normCdf((224.5 - p.adjusted) / ((20 - 6) * 1.1)), 1e-9);
  close(M.probOver(p, 230), 1 - M.normCdf((230 - p.adjusted) / p.sigmaOver), 1e-9);
  // Terminado: sin rango y P(Over) segura
  const end = M.projectTotal({ points: 230, elapsedSec: 2880, remainingSec: 0, line: 224.5, margin: 3, config: cfg });
  assert.equal(end.high, end.adjusted);
  assert.equal(end.pOver, 1);
});

test('paceZScore con paceSigma medido: var = c²·x + d²·x²', () => {
  const ps = { c: 16, d: 7 };
  const r = M.paceZScore({ elapsedSec: 24 * 60, points: 130, line: 240, config: { paceSigma: ps } });
  const sd = Math.sqrt(16 * 16 * 0.5 + 7 * 7 * 0.25);
  close(r.sigmaObs, sd, 1e-9);
  close(r.z, 10 / sd, 1e-9);
  assert.equal(r.points, 130);
});

test('scoreRunStats con runTail: p = frecuencia real de rachas así o mayores', () => {
  const tail = [1, 0.99, 0.9, 0.5, 0.3, 0.2, 0.12, 0.08, 0.06, 0.04, 0.02];
  const plays = [makePlay(60, 2, 0), makePlay(120, 2, 3), makePlay(200, 4, 3), makePlay(260, 7, 3), makePlay(300, 9, 3), makePlay(340, 11, 3), makePlay(400, 14, 3)];
  const r = M.scoreRunStats({ plays, elapsedSec: 400, line: 230, config: { runTail: tail } });
  assert.equal(r.awayRun, 12);   // 14 − 2 desde la canasta del local en 2–3
  assert.equal(r.method, 'empirical');
  close(r.pValue, 0.02, 1e-12);     // 12 supera la tabla → último valor
  assert.equal(r.significant, true);
  const r2 = M.scoreRunStats({ plays: plays.slice(0, 4), elapsedSec: 260, line: 230, config: { runTail: tail } });
  assert.equal(r2.awayRun, 5);
  close(r2.pValue, 0.2, 1e-12);
  assert.equal(r2.significant, false);
});

test('currentRun: racha en curso desde la última canasta del rival', () => {
  const r = M.currentRun([[0, 0, 0], [30, 2, 0], [60, 2, 2], [90, 5, 2], [120, 7, 2]]);
  assert.deepEqual([r.awayRun, r.homeRun, r.leader, r.durationSec], [5, 0, 'away', 60]);
});

test('winProbability con marginQ80: rango 80 % medido y P(cubrir) coherente', () => {
  const q = Array.from({ length: 48 }, (_, t) => 16 - t / 4);
  const cfg = { k: 1, a: 14, b: 4, kWin: 1, pScale: 1, marginQ80: q };
  const w = M.winProbability({ margin: 4, remainingSec: 1440, spread: -6, config: cfg });
  close(w.mean, 4 + 6 * 0.5, 1e-9);
  close(w.hi - w.mean, 16 - 24 / 4, 1e-9);
  close(w.pHomeCover, 1 - M.normCdf((6 - w.mean) / ((16 - 6) / 1.2816)), 1e-9);
  // Reloj a 0 con empate (viene prórroga): no colapsa, usa σ = b
  const tie = M.winProbability({ margin: 0, remainingSec: 0, spread: -6, config: cfg });
  close(tie.pHome, 0.5, 1e-9);
  close(tie.hi - tie.lo, 2 * 1.2816 * 4, 1e-6);
});

test('quarter-dist trae su media de referencia (no la de calibration.js)', () => {
  const QD = require('../js/quarter-dist.js');
  assert.ok(Number.isFinite(QD.leagueAvgTotal) && QD.leagueAvgTotal > 200);
});

test('handicapProb: suma 1, devolución en líneas enteras, coincide con pHomeCover en el spread', () => {
  const q = Array(48).fill(10);
  const cfg = { k: 1, a: 14, b: 4, kWin: 1, pScale: 1, marginQ80: q, coverScale: 1.25 };
  const w = M.winProbability({ margin: 4, remainingSec: 1440, spread: -6.5, config: cfg });
  // En la propia línea del spread: idéntico a "cubre" de la franja
  const main = M.handicapProb(w, -6.5);
  close(main.pHome, w.pHomeCover, 1e-12);
  assert.equal(main.pPush, 0);
  // Lejos del spread usa la σ medida (sin coverScale)
  const far = M.handicapProb(w, -20.5);
  close(far.pHome, 1 - M.normCdf((20.5 - w.mean) / w.sigma), 1e-12);
  // Línea entera: hay devolución y las tres probabilidades suman 1
  const whole = M.handicapProb(w, -7);
  assert.ok(whole.pPush > 0.01 && whole.pPush < 0.1);
  close(whole.pHome + whole.pAway + whole.pPush, 1, 1e-12);
  // Simetría: línea del local −x frente a la del visitante
  const noSp = M.winProbability({ margin: 0, remainingSec: 1440, spread: null, config: cfg });
  close(M.handicapProb(noSp, -3.5).pHome, M.handicapProb(noSp, 3.5).pAway, 1e-12);
  // Sin empates en la NBA: −0.5, 0 y +0.5 dan lo mismo y 0 no tiene devolución
  const p0 = M.handicapProb(w, 0), pm = M.handicapProb(w, -0.5), pp = M.handicapProb(w, 0.5);
  close(p0.pHome, pm.pHome, 1e-12); close(p0.pHome, pp.pHome, 1e-12); assert.equal(p0.pPush, 0);
  assert.ok(M.handicapProb(w, 1.5).pHome >= pp.pHome && M.handicapProb(w, -1.5).pHome <= pm.pHome);
  // Reloj a 0 sin σ: resultado determinista
  const det = M.handicapProb({ mean: 5, sigma: 0, sigmaCover: 0, spreadLine: null }, -4.5);
  assert.deepEqual([det.pHome, det.pAway, det.pPush], [1, 0, 0]);
});

test('handicapLadder: 13 líneas .5, centradas en la más pareja y P decreciente para el local', () => {
  const w = M.winProbability({ margin: -3, remainingSec: 2000, spread: 2.5 });
  const L = M.handicapLadder(w, 6);
  assert.equal(L.length, 13);
  assert.ok(L.every(r => Math.abs(r.line % 1) === 0.5 && r.pPush === 0));
  for (let i = 1; i < L.length; i++) {
    assert.ok(L[i].line < L[i - 1].line);
    assert.ok(L[i].pHome <= L[i - 1].pHome + 1e-12, 'P(local cubre) no decrece con la línea');
  }
  assert.ok(Math.abs(L[6].pHome - 0.5) < 0.1);
});
