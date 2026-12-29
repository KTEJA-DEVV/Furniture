import http from 'node:http';
import crypto from 'node:crypto';
import { config } from './config.js';
import { get } from './db.js';
import { HttpError } from './services/common.js';
import { send, readJson, parseCookies, sessionCookie, serveFile } from './http.js';
import { userFromToken } from './auth.js';
import { matchRoute, guard } from './routes.js';
import { startScheduler, runScheduledJobs } from './scheduler.js';
import { ensureBootstrap } from './bootstrap.js';
import { getUpload } from './services/products.js';

/** Behind a reverse proxy (Render, Fly, Vercel, nginx) the socket address is the proxy; use the address it appended. */
function clientIp(req) {
  if (config.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket?.remoteAddress || 'unknown';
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
  const user = await userFromToken(token);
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

/** Vercel Cron calls this daily with `Authorization: Bearer $CRON_SECRET`. */
async function handleCron(req, res) {
  const given = Buffer.from(String(req.headers.authorization || ''));
  const want = Buffer.from(`Bearer ${config.cronSecret}`);
  if (!config.cronSecret || given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw new HttpError(401, 'Unauthorized');
  const done = await runScheduledJobs(new Date(), { force: true });
  return send(res, 200, { ok: true, done });
}

let booted = null;
/** First-run setup (units + admin from env) once per process. */
const boot = () => (booted ??= ensureBootstrap({ email: config.adminEmail, password: config.adminPassword }).catch((e) => { booted = null; throw e; }));

const SPA_ROUTE = /^\/(admin|unit\/\d+)(\/[a-z-]*)?\/?$/;

/** The request handler used by both `node server/index.js` and the Vercel function in api/index.js. */
export async function requestListener(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    await boot();
    if (url.pathname === '/healthz') { await get('SELECT 1 AS ok'); return send(res, 200, { ok: true }); }
    if (url.pathname === '/api/cron/daily') return await handleCron(req, res);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    if (url.pathname.startsWith('/uploads/')) {
      const up = await getUpload(decodeURIComponent(url.pathname.slice('/uploads/'.length)));
      if (!up) throw new HttpError(404, 'Not found');
      return send(res, 200, up.data, { 'Content-Type': up.type, 'Cache-Control': 'public, max-age=86400, immutable' });
    }
    // Clean app URLs (/, /admin/..., /unit/:id/...) all serve the single-page app; the API enforces access.
    if (url.pathname === '/' || url.pathname === '/login' || SPA_ROUTE.test(url.pathname)) return serveFile(res, config.publicDir, '/index.html');
    return serveFile(res, config.publicDir, url.pathname, { spaFallback: false });
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, details: e.details });
    const msg = String(e?.message);
    if (e?.code === '23505' || /UNIQUE constraint failed/.test(msg)) return send(res, 409, { error: 'That record already exists' });
    if (['23514', '23503', '23502'].includes(e?.code) || /CHECK constraint failed|FOREIGN KEY constraint failed/.test(msg)) {
      return send(res, 409, { error: 'The change violates a data rule and was not applied' });
    }
    console.error(`[error] ${req.method} ${url.pathname}:`, e);
    return send(res, 500, { error: 'Internal server error' });
  }
}

export function createServer() {
  return http.createServer((req, res) => { requestListener(req, res); });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const created = await boot().catch((e) => { console.error('Bootstrap failed:', e.message); process.exit(1); });
  if (created) console.log(`Created the five units and the admin account ${config.adminEmail}.`);
  if (!(await get('SELECT COUNT(*) AS c FROM users')).c) console.warn('No users found. Set ADMIN_EMAIL and ADMIN_PASSWORD to create the first admin, or run "npm run seed" for demo data.');
  const server = createServer();
  server.listen(config.port, () => console.log(`LuxeHome Inventory running on http://localhost:${config.port}`));
  startScheduler();
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
