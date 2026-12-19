/**
 * GV Agenda — server/server.mjs
 *
 * Entrypoint: HTTP puro (cero deps). Sirve public/ y enruta /api/* hacia Api.
 * Escribe pidfile (.runtime/gv-agenda.pid) y lo limpia en SIGTERM/SIGINT
 * (regla de oro de daemons del stack). Bind loopback por default (D-08);
 * KAIROS_HOST=0.0.0.0 para acceso por LAN (celular en el mismo Wi-Fi).
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { extname, join, normalize, resolve, dirname } from 'node:path';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { agendaDataDir } from '../server/data-dir.mjs';
import { Api, readBody, evaluateOnly } from './api.mjs';
import { readMultipart } from './attachments.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(root, 'public');
const dataDir = agendaDataDir(root);
const dbPath = join(dataDir, 'gv-agenda.db');
const runtimeDir = process.env.KAIROS_RUNTIME_DIR || resolve(root, '.runtime');
const pidFile = join(runtimeDir, 'gv-agenda.pid');

const PORT = Number(process.env.KAIROS_PORT || 4196);
const HOST = process.env.KAIROS_HOST || '127.0.0.1';

const api = new Api(dbPath);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = normalize(join(publicDir, rel));
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    // SPA-lite: las rutas desconocidas vuelven al shell.
    const index = join(publicDir, 'index.html');
    if (existsSync(index)) {
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      createReadStream(index).pipe(res);
      return;
    }
    res.writeHead(404).end('Not found');
    return;
  }
  const ext = extname(filePath).toLowerCase();
  const isHashedAsset = /\/(assets|fonts)\//.test(rel) && /\.(woff2|png|jpg|svg|webp)$/.test(ext);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': isHashedAsset ? 'public, max-age=86400' : 'no-cache',
  });
  createReadStream(filePath).pipe(res);
}

const server = createServer(async (req, res) => {
  let url;
  let pathname;
  try {
    url = new URL(req.url, 'http://localhost');
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  try {
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end('Method Not Allowed');
      return;
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[gv-agenda] error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'internal', message: String(err?.message || err) }));
    } else {
      res.end();
    }
  }
});

async function handleApi(req, res, pathname, url) {
  const route = pathname.replace(/^\/api\/?/, '');
  const method = req.method;
  const seg = route.split('/').filter(Boolean);

  // Rutas sin cuerpo
  if (method === 'GET' && route === 'health') return api.health(res);
  if (method === 'GET' && route === 'bootstrap') return api.bootstrap(res);
  if (method === 'GET' && route === 'settings') return api.getSettingsRoute(res);
  if (method === 'GET' && route === 'audit') return api.audit(res, url);
  if (method === 'GET' && route === 'export') return api.exportAll(res, url);
  if (method === 'GET' && route === 'calendar') return api.calendar(res, url);
  if (method === 'GET' && route === 'search') return api.search(res, url);
  if (method === 'GET' && route === 'reminders/due-today') return api.dueToday(res, url);
  if (method === 'GET' && route === 'push/vapid') return api.pushVapid(res);
  if (method === 'GET' && route === 'businesses') return api.listBusinesses(res);

  if (method === 'GET' && route === 'attachments') return api.listAttachments(res, url);
  if (method === 'GET' && seg[0] === 'attachments' && seg.length === 3 && seg[2] === 'file') {
    return api.attachmentFile(seg[1], res);
  }

  // Listados y detalles por tabla (GET sin cuerpo)
  const TABLES_GET = ['contacts', 'events', 'notes', 'reminders', 'calculations'];
  if (method === 'GET' && TABLES_GET.includes(seg[0])) {
    if (seg.length === 1) return api.list(seg[0], req, res, url);
    if (seg.length === 2) return api.getOne(seg[0], seg[1], res);
  }

  // Rutas con cuerpo
  if (['POST', 'PUT', 'DELETE'].includes(method)) {
    if (method === 'POST' && route === 'attachments') {
      return api.createAttachment(await readMultipart(req), res);
    }
    if (seg[0] === 'attachments') {
      const parsed = await readBody(req);
      if (!parsed.ok) return failJson(res, 400, 'invalid_json', { message: 'JSON inválido.' });
      if (method === 'DELETE' && seg.length === 2) return api.removeAttachment(seg[1], parsed.body || {}, res);
      return failJson(res, 404, 'not_found', { message: `Ruta desconocida: ${method} /api/${route}` });
    }
    const parsed = await readBody(req);
    if (!parsed.ok) return failJson(res, 400, 'invalid_json', { message: 'JSON inválido.' });
    const body = parsed.body || {};

    if (method === 'POST' && route === 'undo') return api.undo(body, res);
    if (method === 'POST' && route === 'push/subscribe') return api.pushSubscribe(body, res);
    if (method === 'POST' && route === 'push/unsubscribe') return api.pushUnsubscribe(body, res);
    if (method === 'POST' && route === 'audit/delete') return api.deleteAudit(body, res);
    if (method === 'POST' && route === 'import') return api.importAll(body, res);
    if (method === 'POST' && route === 'import/csv') return api.importCsv(body, res);
    if (method === 'POST' && route === 'calc/evaluate') return evaluateOnly(body, res);
    if (method === 'POST' && route === 'wa/test') return api.waTest(body, res);
    if (method === 'PUT' && route === 'settings') return api.putSettings(body, res);

    // Emprendimientos: /businesses | /businesses/:id
    if (seg[0] === 'businesses') {
      if (seg.length === 1 && method === 'POST') return api.createBusiness(body, res);
      if (seg.length === 2 && method === 'PUT') return api.updateBusiness(seg[1], body, res);
      if (seg.length === 2 && method === 'DELETE') return api.deleteBusiness(seg[1], body, res);
    }

    // CRUD: /contacts | /contacts/:id | /events/:id/status ...
    const table = seg[0];
    const TABLES = ['contacts', 'events', 'notes', 'reminders', 'calculations'];
    if (TABLES.includes(table)) {
      if (seg.length === 1) {
        if (method === 'GET') return api.list(table, req, res, url);
        if (method === 'POST') return api.create(table, body, res);
      } else if (seg.length === 2) {
        const id = seg[1];
        if (method === 'GET') return api.getOne(table, id, res);
        if (method === 'PUT') return api.update(table, id, body, res);
        if (method === 'DELETE') return api.remove(table, id, body, res);
      } else if (table === 'events' && seg.length === 3 && seg[2] === 'occurrence' && method === 'POST') {
        return api.moveOccurrence(seg[1], body, res);
      } else if (seg.length === 3 && seg[2] === 'status' && method === 'POST') {
        return api.setStatus(table, seg[1], body, res);
      } else if (seg.length === 3 && method === 'POST' && seg[2] === 'clone') {
        return api.clone(table, seg[1], body, res);
      } else if (seg.length === 3 && method === 'POST' && (seg[2] === 'archive' || seg[2] === 'unarchive')) {
        return api.setArchived(table, seg[1], body, res, seg[2] === 'archive');
      }
    }
    return failJson(res, 404, 'not_found', { message: `Ruta desconocida: ${method} /api/${route}` });
  }
  return failJson(res, 404, 'not_found', { message: `Ruta desconocida: GET /api/${route}` });
}

function failJson(res, status, error, extra = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error, ...extra }));
}

function lanIps() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  try {
    if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(pidFile, String(process.pid), 'utf8');
  } catch (err) {
    console.error('[gv-agenda] no se pudo escribir pidfile:', err.message);
  }
  console.log(`[gv-agenda] GV Agenda escuchando en http://127.0.0.1:${PORT}`);
  if (HOST === '0.0.0.0') {
    for (const ip of lanIps()) console.log(`[gv-agenda] LAN: http://${ip}:${PORT}`);
  }
  console.log(`[gv-agenda] db: ${dbPath}`);
  // Scheduler de Web Push (RF-56): recordatorios del día → notificación, 1 disparo/día.
  setInterval(() => {
    api.dueReminderPush().catch((err) => console.error('[gv-agenda] push scheduler:', err.message));
  }, 60_000).unref();
  // Scheduler del puente WhatsApp: mismo ciclo, gating honesto (sin config → no-op).
  setInterval(() => {
    api.dueReminderWhatsApp().catch((err) => console.error('[gv-agenda] wa scheduler:', err.message));
  }, 60_000).unref();
});

function shutdown(signal) {
  console.log(`[gv-agenda] ${signal} recibido — cerrando`);
  try { rmSync(pidFile, { force: true }); } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('exit', () => { try { rmSync(pidFile, { force: true }); } catch {} });
