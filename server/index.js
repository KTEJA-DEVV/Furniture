import http from 'node:http';
import { config } from './config.js';
import { get } from './db.js';
import { HttpError } from './services/common.js';
import { send, readJson, parseCookies, sessionCookie, serveFile } from './http.js';
import { userFromToken } from './auth.js';
import { matchRoute, guard } from './routes.js';
import { startScheduler } from './scheduler.js';
import { ensureBootstrap } from './bootstrap.js';

/** Behind a reverse proxy (Render, Fly, nginx) the socket address is the proxy; use the address it appended. */
function clientIp(req) {
  if (config.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function handleApi(req, res, url) {
  const { route, params, pathMatched } = matchRoute(req.method, url.pathname);
  if (!route) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed' : 'Not found');

  if (MUTATING.has(req.method)) {
    // CSRF defence in depth (cookie is SameSite=Strict): reject cross-origin browser requests
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Cross-origin request blocked');
  }
  const token = parseCookies(req).sid;
  const user = userFromToken(token);
  guard(user, route.opts);
  const body = MUTATING.has(req.method) ? await readJson(req) : {};
  const query = Object.fromEntries(url.searchParams);
  const ip = clientIp(req);
  const result = await route.handler({ req, user, token, params, query, body, ip });

  if (result?.__raw) {
    const { body: buf, type, filename } = result.__raw;
    return send(res, 200, buf, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${filename}"` });
  }
  if (result?.__cookie) {
    const { __cookie: c, ...rest } = result;
    const maxAge = c.token ? Math.max(0, Math.floor((c.expires - Date.now()) / 1000)) : 0;
    return send(res, 200, rest, { 'Set-Cookie': sessionCookie(c.token, maxAge) });
  }
  return send(res, 200, result ?? { ok: true });
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    try {
      if (url.pathname === '/healthz') { get('SELECT 1'); return send(res, 200, { ok: true }); }
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      if (url.pathname.startsWith('/uploads/')) return serveFile(res, config.uploadDir, url.pathname.slice('/uploads/'.length));
      // Clean app URLs (/, /admin/..., /unit/:id/...) all serve the single-page app; the API enforces access.
      if (url.pathname === '/' || url.pathname === '/login' || /^\/(admin|unit\/\d+)(\/[a-z-]*)?\/?$/.test(url.pathname)) return serveFile(res, config.publicDir, '/index.html');
      return serveFile(res, config.publicDir, url.pathname, { spaFallback: false });
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message, details: e.details });
      if (/UNIQUE constraint failed/.test(String(e?.message))) return send(res, 409, { error: 'That record already exists' });
      if (/CHECK constraint failed|FOREIGN KEY constraint failed/.test(String(e?.message))) return send(res, 409, { error: 'The change violates a data rule and was not applied' });
      console.error(`[error] ${req.method} ${url.pathname}:`, e);
      return send(res, 500, { error: 'Internal server error' });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (ensureBootstrap({ email: config.adminEmail, password: config.adminPassword })) console.log(`Created the five units and the admin account ${config.adminEmail}.`);
  if (!get('SELECT COUNT(*) c FROM users').c) console.warn('No users found. Set ADMIN_EMAIL and ADMIN_PASSWORD to create the first admin, or run "npm run seed" for demo data.');
  const server = createServer();
  server.listen(config.port, () => console.log(`LuxeHome Inventory running on http://localhost:${config.port}`));
  startScheduler();
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
