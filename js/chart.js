/*
 * Gráfico en vivo de la proyección del total (SVG, sin librerías).
 *
 *   NBAChart.render(host, {
 *     timeline,      // M.projectionTimeline(...)
 *     preLine,       // línea O/U previa (o null)
 *     liveHistory,   // [[segundo de juego, línea en vivo], ...] (o [])
 *     final,         // total final si el partido terminó (o null)
 *     away, home     // abreviaturas, para el tooltip
 *   })
 *
 * Todo el texto que viene de fuera se inserta con textContent.
 */
(function (root) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const REG = 2880, Q = 720, OT = 300;

  function el(name, attrs, parent) {
    const n = document.createElementNS(NS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function html(tag, cls, parent, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }

  const fmt = (v, d) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d === undefined ? 1 : d));

  // "Q3 · 4:17", "Fin Q2", "OT · 1:30"
  function gameTimeLabel(t) {
    let period, start, len;
    if (t <= REG) { period = Math.max(1, Math.ceil(t / Q)); start = (period - 1) * Q; len = Q; }
    else { const k = Math.ceil((t - REG) / OT); period = 4 + k; start = REG + (k - 1) * OT; len = OT; }
    const name = period <= 4 ? 'Q' + period : (period === 5 ? 'OT' : 'OT' + (period - 4));
    const rem = Math.round(start + len - t);
    if (rem <= 0) return 'Fin ' + name;
    return name + ' · ' + Math.floor(rem / 60) + ':' + String(rem % 60).padStart(2, '0');
  }

  // Línea en vivo vigente en el segundo t. Después del último punto observado
  // solo se da por válida si `until` (fin del tramo observado) lo cubre.
  function liveAt(hist, t, until) {
    if (!hist.length || t < hist[0][0] || t > until) return null;
    let v = null;
    for (const [ht, line] of hist) { if (ht <= t) v = line; else break; }
    return v;
  }

  function niceStep(span) {
    return span > 60 ? 20 : span > 30 ? 10 : 5;
  }

  function render(host, data) {
    host.textContent = '';
    const tl = data.timeline || [];
    if (tl.length < 2) {
      html('p', 'note', host, 'El gráfico aparece cuando el partido lleva un par de minutos.');
      return;
    }
    const hist = (data.liveHistory || []).slice().sort((a, b) => a[0] - b[0]);
    const lastT = tl[tl.length - 1].t;
    // Hasta dónde se observó la línea en vivo: el último punto, o "ahora" si se acaba de leer
    const liveUntil = hist.length ? (data.liveFresh ? lastT : hist[hist.length - 1][0]) : -1;

    // ── Leyenda (una fila, arriba) ──
    const legend = html('div', 'chart-legend', host);
    const key = (cls, label) => { const k = html('span', 'lk', legend); html('i', cls, k); html('span', '', k, label); };
    key('k-proj', 'Proyección');
    key('k-band', 'Rango 68 % / 90 %');
    if (hist.length) key('k-live', 'Línea en vivo');
    if (Number.isFinite(data.preLine)) key('k-pre', 'Línea previa');
    if (Number.isFinite(data.final)) key('k-final', 'Total final');

    const wrap = html('div', 'chart-wrap', host);
    const W = Math.max(280, Math.round(host.clientWidth || 600));
    // Más bajo dentro del tablero para que el partido quepa en una pantalla
    const H = host.closest('.dash') ? 200 : (W < 500 ? 210 : 250);
    const m = { l: 38, r: W < 500 ? 56 : 92, t: 12, b: 24 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;

    // ── Escalas ──
    const xMax = Math.max(REG, lastT > REG ? REG + Math.ceil((lastT - REG) / OT) * OT : REG);
    const ys = [];
    tl.forEach(p => ys.push(p.low90, p.high90, p.proj));
    hist.forEach(h => ys.push(h[1]));
    if (Number.isFinite(data.preLine)) ys.push(data.preLine);
    if (Number.isFinite(data.final)) ys.push(data.final);
    const step = niceStep(Math.max(...ys) - Math.min(...ys));
    const yMin = Math.floor((Math.min(...ys) - 2) / step) * step;
    const yMax = Math.ceil((Math.max(...ys) + 2) / step) * step;
    const x = t => m.l + (t / xMax) * iw;
    const y = v => m.t + (1 - (v - yMin) / (yMax - yMin)) * ih;

    const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', tabindex: '0',
      role: 'img', 'aria-label': 'Evolución de la proyección del total. Usa las flechas para recorrer los minutos.' }, wrap);

    // Rejilla y eje Y
    for (let v = yMin; v <= yMax; v += step) {
      el('line', { x1: m.l, x2: m.l + iw, y1: y(v), y2: y(v), class: 'grid' }, svg);
      el('text', { x: m.l - 6, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, svg).textContent = v;
    }
    // Separadores de cuarto y etiquetas en el eje X
    const bounds = [0, Q, 2 * Q, 3 * Q, REG];
    for (let t = REG + OT; t <= xMax; t += OT) bounds.push(t);
    bounds.forEach((t, i) => {
      if (i > 0 && i < bounds.length - 1) el('line', { x1: x(t), x2: x(t), y1: m.t, y2: m.t + ih, class: 'qsep' }, svg);
      if (i < bounds.length - 1) {
        const name = i < 4 ? 'Q' + (i + 1) : (i === 4 ? 'OT' : 'OT' + (i - 3));
        el('text', { x: (x(t) + x(bounds[i + 1])) / 2, y: H - 6, class: 'tick', 'text-anchor': 'middle' }, svg).textContent = name;
      }
    });
    el('line', { x1: m.l, x2: m.l + iw, y1: m.t + ih, y2: m.t + ih, class: 'axis' }, svg);

    // Bandas 90 % y 68 %
    const band = (lo, hi, cls) => {
      const top = tl.map(p => `${x(p.t).toFixed(1)},${y(p[hi]).toFixed(1)}`);
      const bot = tl.slice().reverse().map(p => `${x(p.t).toFixed(1)},${y(p[lo]).toFixed(1)}`);
      el('path', { d: 'M' + top.join('L') + 'L' + bot.join('L') + 'Z', class: cls }, svg);
    };
    band('low90', 'high90', 'band90');
    band('low', 'high', 'band68');

    // Referencias horizontales: línea previa y total final
    const refs = [];
    if (Number.isFinite(data.preLine)) {
      el('line', { x1: m.l, x2: m.l + iw, y1: y(data.preLine), y2: y(data.preLine), class: 'ref-pre' }, svg);
      refs.push({ v: data.preLine, label: 'Previa ' + fmt(data.preLine), cls: 'lbl-muted' });
    }
    if (Number.isFinite(data.final)) {
      el('line', { x1: m.l, x2: m.l + iw, y1: y(data.final), y2: y(data.final), class: 'ref-final' }, svg);
      refs.push({ v: data.final, label: 'Final ' + data.final, cls: 'lbl-strong' });
    }

    // Línea en vivo (escalonada: cada valor rige hasta el siguiente)
    if (hist.length) {
      let d = '';
      hist.forEach(([t, v], i) => {
        const next = i + 1 < hist.length ? hist[i + 1][0] : liveUntil;
        d += (i ? 'L' : 'M') + x(t).toFixed(1) + ',' + y(v).toFixed(1) + 'L' + x(Math.max(t, next)).toFixed(1) + ',' + y(v).toFixed(1);
      });
      el('path', { d, class: 'live-line' }, svg);
      // Etiqueta directa solo si la línea llega hasta el momento actual
      if (liveUntil >= lastT) refs.push({ v: hist[hist.length - 1][1], label: 'En vivo ' + fmt(hist[hist.length - 1][1]), cls: 'lbl-sec' });
      else el('circle', { cx: x(liveUntil), cy: y(hist[hist.length - 1][1]), r: 3, class: 'live-end' }, svg);
    }

    // Proyección
    el('path', { d: 'M' + tl.map(p => `${x(p.t).toFixed(1)},${y(p.proj).toFixed(1)}`).join('L'), class: 'proj-line' }, svg);
    const last = tl[tl.length - 1];
    el('circle', { cx: x(last.t), cy: y(last.proj), r: 4.5, class: 'proj-dot' }, svg);
    refs.push({ v: last.proj, label: 'Proy. ' + fmt(last.proj), cls: 'lbl-strong' });

    // Etiquetas directas a la derecha, separadas para que no se pisen
    refs.sort((a, b) => b.v - a.v);
    let prevY = -Infinity;
    refs.forEach(r => {
      let ly = Math.max(y(r.v) + 4, prevY + 13);
      ly = Math.min(ly, m.t + ih + 4);
      prevY = ly;
      el('text', { x: m.l + iw + 6, y: ly, class: 'dlabel ' + r.cls }, svg).textContent = r.label;
    });

    // ── Interacción: guía vertical + tooltip ──
    const cross = el('line', { y1: m.t, y2: m.t + ih, class: 'crosshair', visibility: 'hidden' }, svg);
    const hoverDot = el('circle', { r: 4.5, class: 'proj-dot', visibility: 'hidden' }, svg);
    const tip = html('div', 'chart-tip', wrap);
    tip.hidden = true;

    const show = i => {
      const p = tl[i];
      cross.setAttribute('x1', x(p.t)); cross.setAttribute('x2', x(p.t)); cross.setAttribute('visibility', 'visible');
      hoverDot.setAttribute('cx', x(p.t)); hoverDot.setAttribute('cy', y(p.proj)); hoverDot.setAttribute('visibility', 'visible');
      tip.textContent = '';
      html('div', 'tt-head', tip, `${gameTimeLabel(p.t)} · ${data.away} ${p.aPts} – ${p.hPts} ${data.home}`);
      const row = (cls, label, value) => { const r = html('div', 'tt-row', tip); html('i', cls, r); html('strong', '', r, value); html('span', '', r, label); };
      row('k-proj', 'proyección', fmt(p.proj));
      row('k-band', 'rango 68 %', `${fmt(p.low, 0)}–${fmt(p.high, 0)}`);
      const lv = liveAt(hist, p.t, liveUntil);
      if (lv !== null) row('k-live', 'línea en vivo', fmt(lv));
      if (p.pOver !== null) row('', 'P(Over línea previa)', (p.pOver * 100).toFixed(1) + '%');
      tip.hidden = false;
      const px = x(p.t);
      tip.style.left = (px > W / 2 ? px - tip.offsetWidth - 12 : px + 12) + 'px';
      tip.style.top = m.t + 'px';
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); hoverDot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    const nearest = px => {
      let best = 0, bd = Infinity;
      tl.forEach((p, i) => { const d = Math.abs(x(p.t) - px); if (d < bd) { bd = d; best = i; } });
      return best;
    };
    let cur = tl.length - 1;
    svg.addEventListener('pointermove', e => {
      const r = svg.getBoundingClientRect();
      cur = nearest((e.clientX - r.left) * (W / r.width));
      show(cur);
    });
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => show(cur));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft') { cur = Math.max(0, cur - 1); show(cur); e.preventDefault(); }
      if (e.key === 'ArrowRight') { cur = Math.min(tl.length - 1, cur + 1); show(cur); e.preventDefault(); }
    });

    // ── Tabla de datos (cada 3 minutos y el último punto) ──
    const det = html('details', 'chart-table', host);
    html('summary', '', det, 'Ver datos');
    const table = html('table', 'team-table', det);
    const hr = html('tr', '', html('thead', '', table));
    ['Momento', 'Marcador', 'Proyección', 'Rango 68 %', 'En vivo', 'P(Over)'].forEach(h => html('th', '', hr, h));
    const tb = html('tbody', '', table);
    tl.filter((p, i) => p.t % 180 === 0 || i === tl.length - 1).forEach(p => {
      const tr = html('tr', '', tb);
      html('td', 'abbr', tr, gameTimeLabel(p.t));
      html('td', '', tr, `${p.aPts}–${p.hPts}`);
      html('td', '', tr, fmt(p.proj));
      html('td', '', tr, `${fmt(p.low, 0)}–${fmt(p.high, 0)}`);
      const lv = liveAt(hist, p.t, liveUntil);
      html('td', '', tr, lv === null ? '–' : fmt(lv));
      html('td', '', tr, p.pOver === null ? '–' : (p.pOver * 100).toFixed(1) + '%');
    });
  }

  root.NBAChart = { render, gameTimeLabel };
})(window);
