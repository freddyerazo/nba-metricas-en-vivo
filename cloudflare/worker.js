/*
 * Worker de Cloudflare: guarda y sirve los datos que graba el registrador,
 * para que la página publicada los lea en cualquier dispositivo.
 *
 *   GET  /live-lines    → historial de la línea en vivo { idPartido: [[seg, línea], ...] }
 *   GET  /performance   → panel Rendimiento (lo mismo que data/performance.js)
 *   PUT  /live-lines    \  solo con  Authorization: Bearer <WRITE_TOKEN>
 *   PUT  /performance   /  (el token es un secreto del Worker y está en el PC del registrador)
 *
 * Almacenamiento: Workers KV (binding NBA_DATA). Lectura pública con CORS.
 */
const KEYS = new Set(['live-lines', 'performance']);
const MAX_BYTES = 5 * 1024 * 1024;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function json(body, status = 200, extra = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors, ...extra }
  });
}

// Comparación en tiempo constante del token
function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !b) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const key = url.pathname.replace(/^\/+|\/+$/g, '');

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!key) return json({ ok: true, keys: [...KEYS] });
    if (!KEYS.has(key)) return json({ error: 'no encontrado' }, 404);

    if (req.method === 'GET' || req.method === 'HEAD') {
      const { value, metadata } = await env.NBA_DATA.getWithMetadata(key, { cacheTtl: 30 });
      if (value === null) return json({ error: 'sin datos' }, 404);
      return json(value, 200, {
        'Cache-Control': 'public, max-age=30',
        ...(metadata && metadata.updated ? { 'Last-Modified': new Date(metadata.updated).toUTCString() } : {})
      });
    }

    if (req.method === 'PUT') {
      const auth = req.headers.get('Authorization') || '';
      if (!sameToken(auth.replace(/^Bearer\s+/i, ''), env.WRITE_TOKEN)) return json({ error: 'token no válido' }, 401);
      const body = await req.text();
      if (body.length > MAX_BYTES) return json({ error: 'demasiado grande' }, 413);
      try { JSON.parse(body); } catch (e) { return json({ error: 'JSON no válido' }, 400); }
      await env.NBA_DATA.put(key, body, { metadata: { updated: Date.now() } });
      return json({ ok: true, key, bytes: body.length });
    }

    return json({ error: 'método no permitido' }, 405);
  }
};
