// Ejecutar con:  node --test tests/standings.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const SD = require('../js/standings.js');

// Evento mínimo con la forma del scoreboard de ESPN
function ev({ id, date, home, away, hs, as, type = 2, completed = true, comp = 'STD', neutral = false }) {
  return {
    id, date, season: { type },
    competitions: [{
      neutralSite: neutral, type: { abbreviation: comp },
      status: { type: { completed } },
      competitors: [
        { homeAway: 'home', team: { id: home, abbreviation: home }, score: String(hs), winner: hs > as },
        { homeAway: 'away', team: { id: away, abbreviation: away }, score: String(as), winner: as > hs }
      ]
    }]
  };
}

test('parseEspnStandings lee la tabla real de ESPN (inicio 2026-27)', () => {
  const st = SD.parseEspnStandings(require('./fixtures/standings_2026-27_inicio.json'));
  assert.equal(st.groups.length, 2);
  assert.deepEqual(st.groups.map(g => g.teams.length), [15, 15]);
  const phi = st.groups[0].teams[0];
  assert.equal(phi.abbr, 'PHI');
  assert.deepEqual([phi.wins, phi.losses, phi.seed, phi.streak, phi.home, phi.road], [2, 0, 1, 'W2', '1-0', '1-0']);
  assert.equal(phi.pointsFor, 220);
  // ordenados por puesto
  assert.ok(st.groups.every(g => g.teams.every((t, i) => i === 0 || t.seed >= g.teams[i - 1].seed)));
});

test('compactGame: solo temporada regular terminada y sin la final de la Copa NBA', () => {
  assert.ok(SD.compactGame(ev({ id: 1, date: 'd', home: 'A', away: 'B', hs: 100, as: 90 })));
  assert.equal(SD.compactGame(ev({ id: 2, date: 'd', home: 'A', away: 'B', hs: 100, as: 90, type: 1 })), null);        // pretemporada
  assert.equal(SD.compactGame(ev({ id: 3, date: 'd', home: 'A', away: 'B', hs: 0, as: 0, completed: false })), null);   // sin terminar
  assert.equal(SD.compactGame(ev({ id: 4, date: 'd', home: 'NY', away: 'SA', hs: 124, as: 113, comp: 'CC', neutral: true })), null); // final Copa
  assert.equal(SD.compactGame(ev({ id: 5, date: 'd', home: 'A', away: 'B', hs: 100, as: 90, neutral: true })).neutral, true);
});

test('recompute: G-P, local/visitante, campo neutral, últimos 10 y racha', () => {
  const games = [
    ['2026-01-01', 'A', 'B', 100, 90],
    ['2026-01-02', 'B', 'A', 95, 99],
    ['2026-01-03', 'A', 'C', 80, 85],
    ['2026-01-04', 'C', 'A', 70, 101, true]   // neutral: no cuenta como local/visitante
  ].map(([date, home, away, hs, as, neutral], i) => SD.compactGame(ev({ id: i, date, home, away, hs, as, neutral })));
  const r = SD.recompute(games);
  assert.deepEqual([r.A.wins, r.A.losses], [3, 1]);
  assert.deepEqual(r.A.home, [1, 1]);
  assert.deepEqual(r.A.road, [1, 0]);
  assert.deepEqual(r.A.last10, [3, 1]);
  assert.equal(r.A.streak, 'W1');
  assert.equal(r.A.pointsFor, 100 + 99 + 80 + 101);
  assert.equal(r.B.streak, 'L2');
  // el orden de entrada no importa
  assert.deepEqual(SD.recompute(games.slice().reverse()).A, r.A);
});

test('compare: coincide, error real y diferencia menor de puntos', () => {
  const rec = { A: { wins: 3, losses: 1, home: [1, 1], road: [1, 0], last10: [3, 1], streak: 'W1', pointsFor: 380, pointsAgainst: 340 } };
  const base = { id: 'A', wins: 3, losses: 1, home: '1-1', road: '1-0', last10: '3-1', streak: 'W1', pointsFor: 380, pointsAgainst: 340 };
  assert.deepEqual(SD.compare([base], rec).A, { ok: true, minor: false, diffs: [] });
  const minor = SD.compare([Object.assign({}, base, { pointsFor: 379 })], rec).A;
  assert.equal(minor.ok, true);
  assert.equal(minor.minor, true);
  const wrong = SD.compare([Object.assign({}, base, { wins: 4 })], rec).A;
  assert.equal(wrong.ok, false);
  assert.equal(wrong.diffs[0].campo, 'Victorias');
  // equipo sin partidos todavía
  assert.equal(SD.compare([{ id: 'Z', wins: 0, losses: 0, home: '0-0', road: '0-0', last10: '0-0', streak: '-', pointsFor: 0, pointsAgainst: 0 }], rec).Z.ok, true);
});

test('zona de clasificación', () => {
  assert.equal(SD.zone(1), 'playoffs');
  assert.equal(SD.zone(6), 'playoffs');
  assert.equal(SD.zone(7), 'playin');
  assert.equal(SD.zone(10), 'playin');
  assert.equal(SD.zone(11), null);
});
