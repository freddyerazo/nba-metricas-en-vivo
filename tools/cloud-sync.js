/*
 * Sube al Worker de Cloudflare (cloudflare/worker.js) lo que graba el
 * registrador, para que la página publicada lo lea en cualquier dispositivo
 * sin hacer commits:
 *   - data/live-lines.js  → GET /live-lines   (cada minuto con partidos en juego)
 *   - data/performance.js → GET /performance  (al cerrar la jornada)
 *
 * El token de escritura está en tools/cloudflare.local.json (excluido de git).
 * Sin ese archivo no hace nada: el registrador sigue funcionando igual.
 *
 *   node tools/cloud-sync.js     → sube los dos archivos
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LOCAL = path.join(__dirname, 'cloudflare.local.json');
const FILES = {
  'live-lines': path.join(ROOT, 'data', 'live-lines.js'),
  performance: path.join(ROOT, 'data', 'performance.js')
};

function localConfig() {
  try { const c = JSON.parse(fs.readFileSync(LOCAL, 'utf8')); return c.url && c.token ? c : null; } catch (e) { return null; }
}

// Extrae el JSON de un archivo "window.X = {...};"
function jsonFromScript(file) {
  const src = fs.readFileSync(file, 'utf8');
  const json = src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1);
  JSON.parse(json);   // valida antes de subir
  return json;
}

async function push(key) {
  const cfg = localConfig();
  if (!cfg || !fs.existsSync(FILES[key])) return { skipped: true };
  const body = jsonFromScript(FILES[key]);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(`${cfg.url.replace(/\/$/, '')}/${key}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body,
      signal: ctrl.signal
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 120)}`);
    return { bytes: body.length };
  } finally { clearTimeout(timer); }
}

module.exports = { push, localConfig };

if (require.main === module) {
  (async () => {
    if (!localConfig()) { console.log('Falta tools/cloudflare.local.json: no se sube nada.'); return; }
    for (const key of Object.keys(FILES)) {
      const r = await push(key);
      console.log(`${key}: ${r.skipped ? 'sin archivo' : (r.bytes / 1024).toFixed(1) + ' KB subidos'}`);
    }
  })().catch(e => { console.error('Error al subir a Cloudflare: ' + e.message); process.exit(1); });
}
