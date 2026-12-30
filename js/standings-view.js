/*
 * Pestaña "Clasificación": tabla de ESPN + contraste automático con la tabla
 * recalculada partido a partido (js/standings.js), y enlaces para verificar
 * a mano en Google, NBA.com y ESPN.
 */
(function () {
  'use strict';

  const SD = window.NBAStandings;
  const API = window.NBAApi;
  const REFRESH_MS = 5 * 60 * 1000;
  const CONCURRENCY = 6;

  const esc = v => String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fix = (v, d) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d));
  const ymd = s => s.slice(0, 10).replace(/-/g, '');

  const state = { loaded: false, loading: false, timer: null, liveTimer: null, standings: null, check: null, live: new Map(), liveGames: [] };
  const LIVE_MS = 30 * 1000;

  // ── Partidos en juego: un color por partido, compartido por sus dos equipos ──
  // Colores distinguibles en tema claro y oscuro; si hay más partidos que
  // colores se repiten, y el aviso "vs RIVAL" deshace la ambigüedad.
  const MATCH_COLORS = ['#2563eb', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#0d9488', '#a21caf', '#ca8a04', '#4f46e5', '#be123c'];
  function liveDetail(st) {
    const name = st.type && st.type.name;
    const q = n => (n <= 4 ? 'Q' + n : n === 5 ? 'OT' : 'OT' + (n - 4));
    if (name === 'STATUS_HALFTIME') return 'Descanso';
    // ESPN a veces deja el estado "en juego" con el reloj a 0.0 al acabar el cuarto
    if (name === 'STATUS_END_PERIOD' || Number(st.clock) === 0 || /^0(:00|\.0)?$/.test(st.displayClock || '')) return 'Fin ' + q(st.period);
    return q(st.period) + ' ' + (st.displayClock || '');
  }
  function setLive(events) {
    const games = (events || []).filter(ev => ev.status && ev.status.type && ev.status.type.state === 'in')
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
    state.live = new Map();
    state.liveGames = games.map((ev, i) => {
      const c = ev.competitions[0];
      const away = c.competitors.find(x => x.homeAway === 'away'), home = c.competitors.find(x => x.homeAway === 'home');
      const g = { color: MATCH_COLORS[i % MATCH_COLORS.length], detail: liveDetail(ev.status), away, home };
      const mk = (me, opp, at) => ({ color: g.color, detail: g.detail, opp: opp.team.abbreviation, at, mine: Number(me.score) || 0, theirs: Number(opp.score) || 0 });
      state.live.set(String(away.team.id), mk(away, home, true));
      state.live.set(String(home.team.id), mk(home, away, false));
      return g;
    });
  }
  async function refreshLive() {
    if (document.hidden || !isVisible() || !state.standings) return;
    try {
      setLive((await API.scoreboard()).events);
      renderTables(state.standings, state.check);
    } catch (e) { /* se reintenta en el siguiente ciclo */ }
  }

  // ── Pestañas (sincronizadas con el hash) ──
  // En vivo / Por jugar / Finalizados comparten el panel de partidos con un
  // filtro distinto (app.js → window.NBAGames); Clasificación tiene el suyo.
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const GAME_VIEWS = ['envivo', 'porjugar', 'finalizados'];
  const OTHER_VIEWS = ['rendimiento', 'clasificacion'];
  function showView(view, focus, fromUser) {
    tabs.forEach(t => {
      const on = t.dataset.view === view;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
      // En el móvil la barra de pestañas se desplaza: se centra la elegida
      // (solo en horizontal, sin mover la página)
      const bar = t.parentElement;
      if (on && bar && bar.scrollWidth > bar.clientWidth) {
        const tb = t.getBoundingClientRect(), bb = bar.getBoundingClientRect();
        bar.scrollLeft += (tb.left - bb.left) - (bb.width - tb.width) / 2;
      }
    });
    const isGames = GAME_VIEWS.includes(view);
    document.getElementById('view-partidos').hidden = !isGames;
    OTHER_VIEWS.forEach(o => { document.getElementById('view-' + o).hidden = view !== o; });
    if (view === 'rendimiento' && window.NBAPerformanceView) window.NBAPerformanceView.show();
    if (isGames) {
      document.getElementById('view-partidos').setAttribute('aria-labelledby', 'tab-' + view);
      if (window.NBAGames) window.NBAGames.setFilter(view, fromUser);
    }
    if (view === 'clasificacion') {
      if (!state.loaded) load();
      clearInterval(state.timer);
      state.timer = setInterval(() => { if (!document.hidden && isVisible()) load(); }, REFRESH_MS);
      clearInterval(state.liveTimer);
      state.liveTimer = setInterval(refreshLive, LIVE_MS);
      if (state.loaded) refreshLive();
    } else {
      clearInterval(state.timer);
      clearInterval(state.liveTimer);
    }
  }
  const isVisible = () => !document.getElementById('view-clasificacion').hidden;
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => { history.replaceState(null, '', '#' + t.dataset.view); showView(t.dataset.view, false, true); });
    t.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      history.replaceState(null, '', '#' + next.dataset.view);
      showView(next.dataset.view, true, true);
    });
  });
  function route() {
    const h = location.hash.replace('#', '');
    if (OTHER_VIEWS.includes(h) || GAME_VIEWS.includes(h)) showView(h, false, true);
    else if (h === 'partidos' && window.NBAGames) window.NBAGames.setFilter(null);   // automático
  }
  window.addEventListener('hashchange', route);
  // app.js elige la pestaña automática (En vivo si hay partidos en juego…)
  window.NBATabs = { select: view => showView(view) };

  // ── Caché de resultados por día (los días cerrados no cambian) ──
  function cacheGet(day) {
    try { const v = localStorage.getItem('nba-games-' + day); return v ? JSON.parse(v) : null; } catch (e) { return null; }
  }
  function cacheSet(day, games) {
    try { localStorage.setItem('nba-games-' + day, JSON.stringify(games)); } catch (e) { /* sin caché */ }
  }

  async function gamesForDays(days, closedBefore, onProgress) {
    const all = [];
    const queue = days.slice();
    let done = 0, fetched = 0;
    async function worker() {
      while (queue.length) {
        const day = queue.shift();
        let games = day < closedBefore ? cacheGet(day) : null;
        if (!games) {
          const sb = await API.scoreboard(day);
          games = (sb.events || []).map(SD.compactGame).filter(Boolean);
          if (day < closedBefore) cacheSet(day, games);
          fetched++;
        }
        all.push(...games);
        onProgress(++done, days.length, fetched);
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return { games: all, fetched };
  }

  // ── Carga y contraste ──
  async function load() {
    if (state.loading) return;
    state.loading = true;
    const box = document.getElementById('verify-box');
    try {
      const [stJson, sbToday] = await Promise.all([API.standings(), API.scoreboard()]);
      const st = SD.parseEspnStandings(stJson);
      state.standings = st;
      setLive(sbToday.events);
      renderTables(st, state.check);

      // Días con partidos de esta temporada hasta hoy (calendario de ESPN)
      const league = sbToday.leagues && sbToday.leagues[0];
      const today = sbToday.day && sbToday.day.date ? ymd(sbToday.day.date) : ymd(new Date().toISOString());
      const days = ((league && league.calendar) || []).map(ymd).filter(d => d <= today);
      // Hoy y ayer pueden tener partidos sin cerrar o correcciones: no se guardan en caché
      const y = new Date(Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6, 8) - 1));
      const closedBefore = ymd(y.toISOString());

      box.innerHTML = `<div class="verify-row"><span class="spinner sm"></span><span id="verify-progress">Contrastando con los resultados partido a partido…</span></div>`;
      const { games } = await gamesForDays(days, closedBefore, (d, n) => {
        const p = document.getElementById('verify-progress');
        if (p) p.textContent = `Contrastando con los resultados partido a partido… ${d}/${n} días`;
      });
      const teams = st.groups.flatMap(g => g.teams);
      const ids = new Set(teams.map(t => t.id));
      // Solo partidos entre equipos NBA (fuera el All-Star y similares)
      const valid = games.filter(g => ids.has(g.home.id) && ids.has(g.away.id));
      const rec = SD.recompute(valid);
      const cmp = SD.compare(teams, rec);
      state.check = { cmp, games: valid.length, days: days.length, when: new Date(), neutral: valid.filter(g => g.neutral).length };
      renderTables(st, state.check);
      renderVerify(st, state.check, teams);
      state.loaded = true;
    } catch (e) {
      box.innerHTML = `<div class="verify-row bad">No se pudo completar el contraste: ${esc(e.message)}</div>`;
      if (!state.standings) {
        document.getElementById('standings-container').innerHTML =
          `<div class="state-box error">Error al cargar la clasificación<small>${esc(e.message)}</small></div>`;
      }
    } finally {
      state.loading = false;
    }
  }

  function seasonLabel(st) {
    const y = st && st.season;
    return y ? `${y - 1}-${String(y).slice(2)}` : '';
  }

  function renderVerify(st, check, teams) {
    const ok = teams.filter(t => check.cmp[t.id].ok);
    const minor = teams.filter(t => check.cmp[t.id].ok && check.cmp[t.id].minor);
    const bad = teams.filter(t => !check.cmp[t.id].ok);
    const season = seasonLabel(st);
    const q = encodeURIComponent(`NBA standings ${season}`);
    const status = bad.length ? 'bad' : 'good';
    document.getElementById('verify-box').innerHTML = `
      <div class="verify-row ${status}">
        <span class="verify-icon" aria-hidden="true">${bad.length ? '✗' : '✓'}</span>
        <span><strong>${ok.length} de ${teams.length} equipos coinciden</strong> con la tabla recalculada a partir de
        ${check.games} resultados de temporada regular (${check.days} días consultados${check.neutral ? `, ${check.neutral} en campo neutral` : ''}).
        ${minor.length ? `${minor.length} con diferencias menores de puntos (±2, correcciones de marcador).` : ''}
        ${bad.length ? `<br>No coinciden: ${bad.map(t => esc(t.abbr)).join(', ')} — revisa el detalle en la tabla.` : ''}
        <span class="verify-time">Comprobado ${esc(check.when.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' }))}.</span></span>
      </div>
      <div class="verify-links">
        <span>Verificar a mano:</span>
        <a href="https://www.google.com/search?q=${q}" target="_blank" rel="noopener">Google ↗</a>
        <a href="https://www.nba.com/standings" target="_blank" rel="noopener">NBA.com ↗</a>
        <a href="https://www.espn.com/nba/standings" target="_blank" rel="noopener">ESPN ↗</a>
      </div>`;
  }

  function badge(check, id) {
    if (!check) return '<span class="vbadge pending" title="Contraste en curso">…</span>';
    const c = check.cmp[id];
    if (!c.ok) {
      const det = c.diffs.filter(d => !d.menor).map(d => `${d.campo}: ESPN ${d.espn} · recalculado ${d.recalculado}`).join('\n');
      return `<span class="vbadge bad" title="${esc(det)}">✗ Revisar</span>`;
    }
    if (c.minor) {
      const det = c.diffs.map(d => `${d.campo}: ESPN ${d.espn} · recalculado ${d.recalculado}`).join('\n');
      return `<span class="vbadge minor" title="${esc(det)}">≈ Menor</span>`;
    }
    return '<span class="vbadge good" title="Coincide con el recálculo partido a partido">✓</span>';
  }

  function renderTables(st, check) {
    const season = seasonLabel(st);
    const confName = n => (/east/i.test(n) ? 'Conferencia Este' : /west/i.test(n) ? 'Conferencia Oeste' : n);
    const html = st.groups.map(g => `
      <section class="conf">
        <h3 class="conf-title">${esc(confName(g.name))} <span>${esc(season)}</span></h3>
        <div class="table-scroll">
          <table class="standings-table">
            <thead><tr>
              <th class="c-seed" title="Puesto en la conferencia">#</th>
              <th class="c-team">Equipo</th>
              <th title="Victorias">G</th><th title="Derrotas">P</th>
              <th title="Porcentaje de victorias">%</th>
              <th title="Partidos detrás del líder">DIF</th>
              <th class="opt" title="Récord en casa">Local</th><th class="opt" title="Récord fuera">Visita</th>
              <th class="opt" title="Últimos 10 partidos">Últ. 10</th><th title="Racha actual">Racha</th>
              <th class="opt" title="Puntos a favor por partido">PF</th><th class="opt" title="Puntos en contra por partido">PC</th>
              <th title="Diferencia media de puntos">±</th>
              <th title="Contraste con los resultados partido a partido">Verif.</th>
            </tr></thead>
            <tbody>${g.teams.map(t => {
              const z = SD.zone(t.seed);
              const lv = state.live.get(t.id);
              const chip = lv ? `<span class="live-chip" title="En juego: ${esc(t.abbr)} ${lv.mine} – ${lv.theirs} ${esc(lv.opp)} · ${esc(lv.detail)}"><span class="lc-dot" aria-hidden="true"></span>${lv.at ? '@' : 'vs'} ${esc(lv.opp)} · ${lv.mine}-${lv.theirs} · ${esc(lv.detail)}</span>` : '';
              return `<tr class="${z ? 'z-' + z : ''}${lv ? ' playing' : ''}"${lv ? ` style="--mc:${lv.color}"` : ''}>
                <td class="c-seed">${t.seed || '–'}</td>
                <td class="c-team"><div class="team-cell">${t.logo ? `<img src="${esc(t.logo)}" alt="" width="22" height="22" loading="lazy">` : ''}<span class="t-abbr">${esc(t.abbr)}</span><span class="t-name">${esc(t.short || t.name)}</span>${chip}</div></td>
                <td>${t.wins ?? '–'}</td><td>${t.losses ?? '–'}</td>
                <td>${t.pct !== null ? t.pct.toFixed(3).replace(/^0/, '') : '–'}</td>
                <td>${esc(t.gb || '–')}</td>
                <td class="opt">${esc(t.home || '–')}</td><td class="opt">${esc(t.road || '–')}</td>
                <td class="opt">${esc(t.last10 || '–')}</td>
                <td class="${/^W/.test(t.streak || '') ? 'pos' : /^L/.test(t.streak || '') ? 'neg' : ''}">${esc((t.streak || '–').replace(/^W/, 'G').replace(/^L/, 'P'))}</td>
                <td class="opt">${fix(t.ppg, 1)}</td><td class="opt">${fix(t.oppg, 1)}</td>
                <td class="${t.diff > 0 ? 'pos' : t.diff < 0 ? 'neg' : ''}">${t.diff === null ? '–' : (t.diff > 0 ? '+' : '') + t.diff.toFixed(1)}</td>
                <td>${badge(check, t.id)}</td>
              </tr>`;
            }).join('')}</tbody>
          </table>
        </div>
      </section>`).join('');
    const legend = state.liveGames.length
      ? `<div class="live-legend"><span class="ll-title">En juego ahora (${state.liveGames.length}):</span>${state.liveGames.map(m =>
          `<span class="live-chip" style="--mc:${m.color}"><span class="lc-dot" aria-hidden="true"></span>${esc(m.away.team.abbreviation)} ${esc(m.away.score)} – ${esc(m.home.score)} ${esc(m.home.team.abbreviation)} · ${esc(m.detail)}</span>`).join('')}
          <span class="ll-note">Los dos equipos de cada partido llevan el mismo color. Se actualiza cada 30 s.</span></div>`
      : '<div class="live-legend empty">Ahora no hay partidos en juego. Cuando los haya, los dos equipos de cada partido se resaltarán con el mismo color.</div>';
    document.getElementById('standings-container').innerHTML = legend + html + `
      <p class="how-note">
        <span class="zone-key z-playoffs"></span> Puestos 1–6: playoffs directos ·
        <span class="zone-key z-playin"></span> 7–10: play-in. Racha: G = ganados, P = perdidos seguidos.
        El contraste recalcula G-P, local, visitante, últimos 10, racha y puntos con cada resultado final de ESPN, con las reglas oficiales:
        la final de la Copa NBA no cuenta y los partidos en campo neutral no suman como local ni visitante.
        Es un contraste de consistencia dentro de ESPN; para una fuente externa usa los enlaces de verificación.
      </p>`;
  }

  // El botón ↻ de la cabecera actualiza esta vista cuando está abierta
  window.NBAStandingsView = { load };

  route();
})();
