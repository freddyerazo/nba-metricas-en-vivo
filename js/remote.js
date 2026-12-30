/*
 * Datos grabados por el registrador, servidos desde un Worker de Cloudflare
 * (cloudflare/worker.js). Así la línea en vivo grabada y el panel Rendimiento
 * llegan a cualquier dispositivo al momento, sin subir archivos a GitHub.
 *
 * Lectura pública; escribir exige un token que solo está en el PC del
 * registrador. Si la nube no responde, la página sigue con los archivos de
 * data/ (live-lines.js y performance.js) que vienen con ella.
 */
(function () {
  'use strict';
  const CONFIG = { url: 'https://nba-metricas-en-vivo.nba-metricas.workers.dev' };
  const LINES_MS = 60000;
  let busy = false;

  async function get(key) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 15000) : null;
    try {
      const r = await fetch(`${CONFIG.url}/${key}`, { signal: ctrl ? ctrl.signal : undefined });
      return r.ok ? await r.json() : null;
    } catch (e) { return null; } finally { if (timer) clearTimeout(timer); }
  }

  // Une la línea en vivo de la nube con la que trae la página: por partido se
  // queda la serie que llega más lejos en el partido.
  function mergeLines(remote) {
    if (!remote || typeof remote !== 'object') return false;
    const L = window.NBALiveLines || (window.NBALiveLines = {});
    let changed = false;
    for (const id of Object.keys(remote)) {
      const r = remote[id], l = L[id];
      if (!Array.isArray(r) || !r.length) continue;
      const end = a => (a && a.length ? a[a.length - 1][0] : -1);
      if (!l || end(r) > end(l) || (end(r) === end(l) && r.length !== l.length)) { L[id] = r; changed = true; }
    }
    return changed;
  }

  async function refreshLines() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      if (mergeLines(await get('live-lines')) && window.NBAGames && window.NBAGames.refresh) window.NBAGames.refresh();
    } finally { busy = false; }
  }

  async function refreshPerformance() {
    const doc = await get('performance');
    if (!doc || !Array.isArray(doc.games)) return;
    const local = window.NBAPerformance;
    if (local && local.generated && doc.generated && doc.generated <= local.generated) return;
    window.NBAPerformance = doc;
    const view = document.getElementById('view-rendimiento');
    if (view && !view.hidden && window.NBAPerformanceView) window.NBAPerformanceView.show();
  }

  window.NBARemote = { CONFIG, refreshLines, refreshPerformance, mergeLines };
  if (!CONFIG.url) return;
  refreshLines();
  refreshPerformance();
  setInterval(refreshLines, LINES_MS);
  setInterval(refreshPerformance, 15 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshLines(); });
})();
