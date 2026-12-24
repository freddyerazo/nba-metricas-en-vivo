/*
 * Acceso a la API pública de ESPN.
 * ESPN responde con `Access-Control-Allow-Origin: *`, así que la llamada
 * directa funciona incluso abriendo el HTML con doble clic. El proxy solo
 * se usa como respaldo si la directa falla.
 */
(function (root) {
  'use strict';

  const BASE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
  const TIMEOUT_MS = 10000;

  const STRATEGIES = [
    { name: 'directo', url: u => u },
    { name: 'corsproxy', url: u => 'https://corsproxy.io/?url=' + encodeURIComponent(u) }
  ];
  let preferred = 0;

  async function fetchWithTimeout(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // Prueba primero la estrategia que funcionó la última vez.
  async function getJSON(url) {
    const order = [preferred].concat(STRATEGIES.map((_, i) => i).filter(i => i !== preferred));
    let lastErr;
    for (const i of order) {
      try {
        const data = await fetchWithTimeout(STRATEGIES[i].url(url));
        preferred = i;
        return data;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error('No se pudo conectar con ESPN (' + (lastErr && lastErr.message) + ')');
  }

  // fecha: 'YYYYMMDD' opcional; sin ella ESPN devuelve la jornada actual.
  function scoreboard(fecha) {
    return getJSON(BASE + '/scoreboard' + (fecha ? '?dates=' + fecha : ''));
  }

  function summary(eventId) {
    return getJSON(BASE + '/summary?event=' + encodeURIComponent(eventId));
  }

  // Líneas previa y en vivo (API "core"; caché de ~2 min en ESPN).
  function odds(eventId) {
    const id = encodeURIComponent(eventId);
    return getJSON(`https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/${id}/competitions/${id}/odds`);
  }

  // Clasificación (ojo: va en /apis/v2/, no en /apis/site/v2/ como el resto)
  function standings(season) {
    return getJSON('https://site.api.espn.com/apis/v2/sports/basketball/nba/standings' + (season ? '?season=' + encodeURIComponent(season) : ''));
  }

  root.NBAApi = { scoreboard, summary, odds, standings };
})(window);
