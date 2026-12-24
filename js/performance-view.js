/*
 * Pestaña "Rendimiento":
 *  1) Modelo frente al resultado real, en partidos terminados (data/performance.js,
 *     generado por tools/build-performance.js al cerrar cada jornada).
 *  2) Señales registradas desde la calculadora de cuarto, liquidadas solas al
 *     terminar el cuarto (se guardan en este navegador).
 */
(function () {
  'use strict';

  const M = window.NBAMetrics;
  const API = window.NBAApi;
  const KEY = 'nba-signals';

  const esc = v => String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const num = (v, d) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d === undefined ? 1 : d));
  const pct = v => (v === null || v === undefined || !Number.isFinite(v) ? '–' : (v * 100).toFixed(1) + '%');
  const signed = (v, d) => (!Number.isFinite(v) ? '–' : (v > 0 ? '+' : '') + v.toFixed(d === undefined ? 1 : d));
  const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

  // ── Señales (localStorage) ──
  const mem = { list: [] };
  function load() { try { const v = localStorage.getItem(KEY); return v ? JSON.parse(v) : mem.list; } catch (e) { return mem.list; } }
  function save(list) { mem.list = list; try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* solo memoria */ } }
  window.NBASignals = {
    add(sig) { const l = load(); l.unshift(Object.assign({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 6), created: new Date().toISOString(), settled: null }, sig)); save(l); },
    list: load
  };

  // Liquidar las pendientes con los parciales actuales de ESPN
  async function settlePending() {
    const list = load();
    const pending = list.filter(s => !s.settled);
    if (!pending.length) return false;
    const days = [...new Set(pending.map(s => s.day).filter(Boolean))];
    let changed = false;
    for (const day of days) {
      let sb;
      try { sb = await API.scoreboard(day); } catch (e) { continue; }
      for (const sig of pending.filter(s => s.day === day)) {
        const ev = (sb.events || []).find(e => e.id === sig.gameId);
        if (!ev) continue;
        const c = ev.competitions[0];
        const side = h => c.competitors.find(x => x.homeAway === h);
        const ls = t => (t && t.linescores ? t.linescores.map(q => Number(q.value) || 0) : []);
        const clock = M.gameClock(ev.status);
        const away = side('away'), home = side('home');
        const r = M.settleSignal(sig, {
          state: clock.state, period: clock.period, inBreak: clock.inBreak,
          awayLs: M.consistentLinescores(ls(away), Number(away.score) || 0, clock.period),
          homeLs: M.consistentLinescores(ls(home), Number(home.score) || 0, clock.period)
        });
        if (r) { sig.settled = r; changed = true; }
      }
    }
    if (changed) save(list);
    return changed;
  }

  // ── Render ──
  function tile(label, value, sub) {
    return `<div class="tile"><div class="tile-label">${label}</div><div class="tile-value">${value}</div>${sub ? `<div class="tile-sub">${sub}</div>` : ''}</div>`;
  }

  function modelSection() {
    const P = window.NBAPerformance;
    const games = (P && P.games) || [];
    if (!games.length) {
      return `<section class="perf-block"><h3 class="conf-title">Modelo frente al resultado</h3>
        <p class="note">Aún no hay partidos evaluados. Se generan solos al terminar cada jornada (tarea programada) o con <code>node tools/build-performance.js</code>.</p></section>`;
    }
    const mo = i => games.map(g => g.moments[i]);
    const half = mo(0), q3 = mo(1);
    const withLive = q3.filter(m => m.live !== null);
    const qs = games.flatMap(g => g.quarters);
    const brier = half.map((m, i) => (m.pHome - (games[i].homeWon ? 1 : 0)) ** 2);
    const pickOk = half.filter((m, i) => (m.pHome >= 0.5) === games[i].homeWon).length;
    const in68 = half.concat(q3).filter(m => m.in68).length / (half.length + q3.length);
    const small = games.length < 30 ? `<p class="note warn">Con ${games.length} partidos los porcentajes todavía oscilan mucho; hacen falta ≥ 30 para sacar conclusiones.</p>` : '';

    const rows = games.map(g => {
      const [h, e] = [g.moments[0], g.moments[1]];
      const winner = g.homeWon ? g.home : g.away;
      const fav = h.pHome >= 0.5 ? g.home : g.away;
      return `<tr>
        <td class="c-team">${esc(g.date.slice(5))}</td>
        <td class="c-team"><strong>${esc(g.away)}@${esc(g.home)}</strong> <span class="t-name">${g.awayScore}-${g.homeScore}</span></td>
        <td>${num(g.line)}</td>
        <td><strong>${g.final}</strong></td>
        <td>${num(h.proj)} <span class="${h.in68 ? 'ok' : 'miss'}">${signed(h.err)}</span></td>
        <td>${num(e.proj)} <span class="${e.in68 ? 'ok' : 'miss'}">${signed(e.err)}</span></td>
        <td>${e.live === null ? '–' : `${num(e.live)} <span>${signed(e.liveErr)}</span>`}</td>
        <td>${esc(fav)} ${pct(Math.max(h.pHome, 1 - h.pHome))} ${fav === winner ? '✓' : '✗'}</td>
      </tr>`;
    }).join('');

    return `<section class="perf-block">
      <h3 class="conf-title">Modelo frente al resultado <span>${games.length} partidos · actualizado ${esc((P.generated || '').slice(0, 10))}</span></h3>
      <div class="tiles">
        ${tile('Error al descanso', num(mean(half.map(m => Math.abs(m.err)))) + '<span class="unit">pts</span>', 'proyección del total, error medio')}
        ${tile('Error fin del Q3', num(mean(q3.map(m => Math.abs(m.err)))) + '<span class="unit">pts</span>',
          withLive.length ? `línea en vivo: ${num(mean(withLive.map(m => Math.abs(m.liveErr))))} · nuestra en esos ${withLive.length}: ${num(mean(withLive.map(m => Math.abs(m.err))))}` : 'sin línea en vivo grabada aún')}
        ${tile('Dentro del rango 68 %', pct(in68), 'objetivo ≈ 68 %')}
        ${tile('Cuartos en rango 80 %', pct(qs.filter(q => q.in80).length / qs.length), `objetivo ≈ 80 % · ${qs.length} cuartos`)}
        ${tile('Ganador al descanso', `${pickOk}/${half.length}`, `Brier ${num(mean(brier), 3)} (0.25 = moneda)`)}
      </div>
      ${small}
      <div class="table-scroll"><table class="standings-table perf-table">
        <thead><tr><th class="c-team">Fecha</th><th class="c-team">Partido</th><th>Línea</th><th>Final</th>
          <th title="Proyección en el descanso y error (final − proyección); en gris si cayó dentro del rango 68 %">Descanso</th>
          <th title="Proyección al final del Q3 y error">Fin Q3</th>
          <th title="Línea en vivo de la casa al final del Q3 y error (si se grabó)">Casa fin Q3</th>
          <th title="Favorito según nuestra probabilidad en el descanso y si ganó">Favorito descanso</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
    </section>`;
  }

  const MK = { total: 'Total', home: 'Total local', away: 'Total visitante', spread: 'Hándicap' };
  function signalsSection() {
    const list = load();
    const settled = list.filter(s => s.settled);
    const bets = settled.filter(s => s.settled.pick);
    const wins = bets.filter(s => s.settled.result === 'win').length;
    const profit = bets.reduce((a, s) => a + s.settled.profit, 0);
    const evMean = mean(list.filter(s => (s.ev1 > 0 || s.ev2 > 0)).map(s => Math.max(s.ev1, s.ev2)));
    const rows = list.map(s => {
      const pick = s.settled ? s.settled.pick : (s.ev1 > 0 || s.ev2 > 0 ? (s.ev1 >= s.ev2 ? 1 : 2) : null);
      const side = pick === 1 ? s.s1 : pick === 2 ? s.s2 : 'sin valor';
      const odds = pick === 1 ? s.o1 : pick === 2 ? s.o2 : null;
      const p = pick === 1 ? s.pOver : pick === 2 ? s.pUnder : null;
      const ev = pick === 1 ? s.ev1 : pick === 2 ? s.ev2 : Math.max(s.ev1, s.ev2);
      const st = !s.settled ? '<span class="vbadge pending">Pendiente</span>'
        : !s.settled.pick ? '<span class="vbadge good">Liquidada</span>'
        : s.settled.result === 'win' ? `<span class="res-win">Ganada ${signed(s.settled.profit, 2)}</span>`
        : s.settled.result === 'push' ? '<span class="vbadge minor">Devolución</span>' : '<span class="res-lose">Perdida −1.00</span>';
      return `<tr>
        <td class="c-team">${esc(s.created.slice(5, 16).replace('T', ' '))}</td>
        <td class="c-team"><strong>${esc(s.matchup)}</strong> <span class="t-name">Q${s.quarter} · ${Math.floor(s.remSec / 60)}:${String(Math.round(s.remSec % 60)).padStart(2, '0')}</span></td>
        <td class="c-team">${esc(MK[s.type] || s.type)} ${esc(s.type === 'spread' ? signed(s.line) : num(s.line))}</td>
        <td class="c-team">${esc(side)}${odds ? ' @' + num(odds, 2) : ''}</td>
        <td>${pct(p)}</td>
        <td>${Number.isFinite(ev) ? signed(ev * 100) + '%' : '–'}</td>
        <td>${s.settled ? esc(String(s.settled.actual)) : '–'}</td>
        <td>${st}</td>
        <td><button class="btn btn-icon" type="button" data-del="${esc(s.id)}" aria-label="Borrar señal" title="Borrar">✕</button></td>
      </tr>`;
    }).join('');
    return `<section class="perf-block">
      <h3 class="conf-title">Señales registradas <span>calculadora de cuarto · en este navegador</span></h3>
      <div class="tiles">
        ${tile('Registradas', list.length, `${list.length - settled.length} pendientes`)}
        ${tile('Apuestas con valor', bets.length, 'lado con valor esperado > 0, ya liquidadas')}
        ${tile('Aciertos', bets.length ? `${wins}/${bets.length}` : '–', bets.length ? pct(wins / bets.length) : '')}
        ${tile('Beneficio', bets.length ? signed(profit, 2) + '<span class="unit">u</span>' : '–', bets.length ? `ROI ${signed(profit / bets.length * 100)}% · esperado ${Number.isFinite(evMean) ? signed(evMean * 100) + '%' : '–'}` : 'a 1 unidad por señal')}
      </div>
      ${list.length ? `<div class="table-scroll"><table class="standings-table perf-table">
        <thead><tr><th class="c-team">Registrada</th><th class="c-team">Partido</th><th class="c-team">Mercado</th><th class="c-team">Lado con valor</th><th>Prob.</th><th>Valor</th><th>Real</th><th>Estado</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table></div>
        <p class="note">Una muestra pequeña no demuestra nada: con cientos de señales se ve si el valor esperado se cumple. <button class="btn" type="button" data-del-all>Borrar todas</button></p>`
        : '<p class="note">Todavía no hay señales. En un partido en vivo, escribe la línea y las dos cuotas en la calculadora de cuarto y pulsa <strong>Registrar señal</strong>: se liquidará sola al terminar el cuarto.</p>'}
    </section>`;
  }

  function render() {
    document.getElementById('perf-container').innerHTML = modelSection() + signalsSection();
  }

  document.getElementById('perf-container').addEventListener('click', e => {
    const d = e.target.closest('[data-del]');
    if (d) { save(load().filter(s => s.id !== d.dataset.del)); render(); return; }
    if (e.target.closest('[data-del-all]') && confirm('¿Borrar todas las señales registradas?')) { save([]); render(); }
  });

  let timer = null;
  window.NBAPerformanceView = {
    show() {
      render();
      settlePending().then(changed => { if (changed) render(); });
      clearInterval(timer);
      timer = setInterval(() => {
        if (document.getElementById('view-rendimiento').hidden) { clearInterval(timer); return; }
        settlePending().then(changed => { if (changed) render(); });
      }, 30000);
    }
  };
})();
