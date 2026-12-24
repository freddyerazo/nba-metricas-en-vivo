/*
 * Clasificación NBA: lectura de la tabla de ESPN y contraste con una
 * recalculada partido a partido a partir de los resultados finales.
 * Funciones puras: se usan en el navegador (window.NBAStandings) y en Node.
 */
(function (root) {
  'use strict';

  const statOf = (entry, name) => (entry.stats || []).find(s => s.name === name || s.type === name);
  const num = v => (v === undefined || v === null || v === '-' || v === '' ? null : Number(String(v).replace('+', '')));

  // "12-3" → [12, 3]
  function parseRecord(s) {
    const m = /^(\d+)-(\d+)$/.exec(String(s || '').trim());
    return m ? [Number(m[1]), Number(m[2])] : null;
  }

  // Respuesta de /apis/v2/sports/basketball/nba/standings → estructura plana
  function parseEspnStandings(json) {
    const groups = (json.children || []).map(conf => {
      const st = conf.standings || {};
      const teams = (st.entries || []).map(e => {
        const v = n => { const s = statOf(e, n); return s ? (s.summary || s.displayValue) : null; };
        const logo = (e.team.logos || []).find(l => (l.rel || []).includes('dark')) || (e.team.logos || [])[0];
        return {
          id: String(e.team.id),
          abbr: e.team.abbreviation,
          name: e.team.displayName,
          short: e.team.shortDisplayName,
          logo: logo ? logo.href : null,
          wins: num(v('wins')),
          losses: num(v('losses')),
          pct: num(v('winPercent')),
          gb: v('gamesBehind'),
          seed: num(v('playoffSeed')),
          streak: v('streak'),
          home: v('Home') || v('home'),
          road: v('Road') || v('road'),
          last10: v('Last Ten Games') || v('lasttengames'),
          conf: v('vs. Conf.') || v('vsconf'),
          ppg: num(v('avgPointsFor')),
          oppg: num(v('avgPointsAgainst')),
          diff: num(v('differential')),
          pointsFor: num(v('pointsFor')),
          pointsAgainst: num(v('pointsAgainst'))
        };
      }).sort((a, b) => (a.seed || 99) - (b.seed || 99));
      return { name: conf.name, abbr: conf.abbreviation, season: st.season, seasonType: st.seasonType, teams };
    });
    return { season: groups[0] && groups[0].season, groups };
  }

  /*
   * Resumen compacto de un partido terminado de temporada regular (o null).
   * Reglas de la clasificación oficial, comprobadas con la temporada 2025-26:
   *  - la final de la Copa NBA (tipo de competición "CC") NO cuenta;
   *  - en campo neutral (México, Europa…) cuenta para G-P pero no como
   *    local ni como visitante.
   */
  function compactGame(ev) {
    if (!ev || !ev.season || ev.season.type !== 2) return null;
    const c = ev.competitions && ev.competitions[0];
    if (!c || !c.status || !c.status.type || !c.status.type.completed) return null;
    if (c.type && c.type.abbreviation === 'CC') return null;
    const side = h => {
      const t = c.competitors.find(x => x.homeAway === h);
      return t ? { id: String(t.team.id), abbr: t.team.abbreviation, score: Number(t.score) || 0, winner: !!t.winner } : null;
    };
    const home = side('home'), away = side('away');
    if (!home || !away) return null;
    return { id: ev.id, date: ev.date, neutral: !!c.neutralSite, home, away };
  }

  /*
   * Tabla recalculada a partir de los partidos (ordenados o no).
   * Devuelve { teamId: { wins, losses, home:[g,p], road:[g,p], last10:[g,p], streak, pointsFor, pointsAgainst, games } }
   */
  function recompute(games) {
    const sorted = games.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const out = {};
    const row = id => out[id] || (out[id] = { wins: 0, losses: 0, home: [0, 0], road: [0, 0], results: [], pointsFor: 0, pointsAgainst: 0, games: 0 });
    for (const g of sorted) {
      for (const [me, opp, where] of [[g.home, g.away, 'home'], [g.away, g.home, 'road']]) {
        const r = row(me.id);
        const won = me.winner || (!opp.winner && me.score > opp.score);
        r.games++;
        r.pointsFor += me.score; r.pointsAgainst += opp.score;
        if (won) r.wins++; else r.losses++;
        if (!g.neutral) r[where][won ? 0 : 1]++;
        r.results.push(won ? 'W' : 'L');
      }
    }
    for (const r of Object.values(out)) {
      const last = r.results.slice(-10);
      r.last10 = [last.filter(x => x === 'W').length, last.filter(x => x === 'L').length];
      let n = 0;
      const lastRes = r.results[r.results.length - 1];
      for (let i = r.results.length - 1; i >= 0 && r.results[i] === lastRes; i--) n++;
      r.streak = lastRes ? lastRes + n : null;
      delete r.results;
    }
    return out;
  }

  /*
   * Compara cada equipo de ESPN con la tabla recalculada.
   * Devuelve { teamId: { ok, minor, diffs: [{campo, espn, recalculado, menor}] } }
   * Una diferencia de ±2 en puntos totales es "menor": en 2025-26 aparecieron
   * cuatro de 1 punto (correcciones de marcador), con todo lo demás idéntico.
   */
  const POINTS_TOLERANCE = 2;
  function compare(espnTeams, rec) {
    const out = {};
    for (const t of espnTeams) {
      const r = rec[t.id] || { wins: 0, losses: 0, home: [0, 0], road: [0, 0], last10: [0, 0], streak: null, pointsFor: 0, pointsAgainst: 0 };
      const diffs = [];
      const check = (campo, espn, mine) => {
        if (String(espn) === String(mine)) return;
        const menor = /^Puntos/.test(campo) && Math.abs(Number(espn) - Number(mine)) <= POINTS_TOLERANCE;
        diffs.push({ campo, espn, recalculado: mine, menor });
      };
      check('Victorias', t.wins, r.wins);
      check('Derrotas', t.losses, r.losses);
      const rec2 = (x) => x[0] + '-' + x[1];
      if (parseRecord(t.home)) check('Local', t.home, rec2(r.home));
      if (parseRecord(t.road)) check('Visitante', t.road, rec2(r.road));
      if (parseRecord(t.last10)) check('Últimos 10', t.last10, rec2(r.last10));
      if (t.streak && t.streak !== '-' && r.streak) check('Racha', t.streak, r.streak);
      if (t.pointsFor !== null) check('Puntos a favor', t.pointsFor, r.pointsFor);
      if (t.pointsAgainst !== null) check('Puntos en contra', t.pointsAgainst, r.pointsAgainst);
      out[t.id] = { ok: diffs.every(d => d.menor), minor: diffs.some(d => d.menor), diffs };
    }
    return out;
  }

  // Zona según el puesto de conferencia: 1–6 playoffs directos, 7–10 play-in
  function zone(seed) {
    if (!seed) return null;
    return seed <= 6 ? 'playoffs' : seed <= 10 ? 'playin' : null;
  }

  const api = { parseRecord, parseEspnStandings, compactGame, recompute, compare, zone };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NBAStandings = api;
})(typeof window !== 'undefined' ? window : this);
