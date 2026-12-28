// Dev harness: bundles public/js into one classic script and snapshots real API responses
// (from the seeded database) so every page can be rendered from file:// in a headless browser.
// Usage: node test/ui/build.mjs   (requires `npm run seed` first)  ->  test/ui/out/index.html
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const jsRoot = path.join(root, 'public/js');
const out = path.join(here, 'out');
fs.mkdirSync(out, { recursive: true });

// ---- bundle -------------------------------------------------------------------------------
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : files.push(p); } })(jsRoot);
const resolve = (from, spec) => path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
let bundle = 'const __mods = {}; const __cache = {};\nfunction __req(id) { if (!__cache[id]) { const m = {}; __cache[id] = m; __mods[id](m); } return __cache[id]; }\n';
for (const f of files) {
  const id = path.relative(jsRoot, f).split(path.sep).join('/');
  let src = fs.readFileSync(f, 'utf8');
  const names = [];
  src = src.replace(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';?/gm, (_, list, spec) => `const {${list.replace(/\s+as\s+/g, ': ')}} = __req('${resolve(id, spec)}');`);
  src = src.replace(/import\(\s*'([^']+)'\s*\)/g, (_, spec) => `Promise.resolve(__req('${resolve(id, spec)}'))`);
  src = src.replace(/^export\s+(async\s+function|function|const|class)\s+([A-Za-z0-9_$]+)/gm, (_, kw, name) => { names.push(name); return `${kw} ${name}`; });
  src = src.replace(/^export\s+\{([^}]*)\};?/gm, (_, list) => { list.split(',').map((s) => s.trim()).filter(Boolean).forEach((n) => names.push(n)); return ''; });
  bundle += `__mods['${id}'] = function (__exports) {\n${src}\nObject.assign(__exports, { ${names.join(', ')} });\n};\n`;
}
bundle += "__req('app.js');\n";
fs.writeFileSync(path.join(out, 'bundle.js'), bundle);

// ---- fixtures from the real server ---------------------------------------------------------------
process.env.DB_PATH = path.join(root, 'data/inventory.db');
process.env.BACKUP_DIR = path.join(root, 'data/backups');
const { createServer } = await import('../../server/index.js');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function snapshot(email, password, portal, unit_id) {
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, portal, unit_id }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const get = async (p) => { const r = await fetch(base + p, { headers: { Cookie: cookie } }); if (!r.ok) return { __status: r.status, error: (await r.json()).error }; return r.json(); };
  const F = {};
  const paths = ['/api/auth/me', '/api/branches/lookup', '/api/branches', '/api/notifications', '/api/dashboard', '/api/inventory', '/api/products', '/api/suppliers', '/api/transfers', '/api/reports',
    '/api/reports/snapshots', '/api/analytics', '/api/users', '/api/activity', '/api/activity/mine', '/api/settings', '/api/transactions', '/api/search'];
  for (const p of paths) F[p] = await get(p);
  for (const prod of F['/api/products'].slice(0, 3)) F[`/api/products/${prod.id}`] = await get(`/api/products/${prod.id}`);
  for (const t of F['/api/transfers'].slice(0, 8)) F[`/api/transfers/${t.id}`] = await get(`/api/transfers/${t.id}`);
  return F;
}
const fixtures = { admin: await snapshot('owner@luxehome.test', 'Admin@12345', 'admin'), branch: await snapshot('unit2@luxehome.test', 'Branch@12345', 'unit', 2) };
server.close();
fs.writeFileSync(path.join(out, 'fixtures.js'), `window.__FIXTURES = ${JSON.stringify(fixtures)};`);

fs.writeFileSync(path.join(out, 'shim.js'), `
const q = new URLSearchParams(location.search);
const F = window.__FIXTURES[q.get('role') === 'branch' ? 'branch' : 'admin'];
// the app reads window.__testPath instead of location when running from file://
window.__testPath = q.get('path') || (q.get('role') === 'branch' ? '/unit/2/dashboard' : '/admin/dashboard');
const anon = q.get('anon') === '1';
const down = q.get('down') === '1';
const UNITS = [1, 2, 3, 4, 5].map((i) => ({ id: i, name: 'Unit ' + i, code: 'U' + i }));
window.__calls = [];
window.fetch = async (url, opts = {}) => {
  if (down) throw new TypeError('Failed to fetch');
  const u = new URL(url, 'http://x');
  window.__calls.push((opts.method || 'GET') + ' ' + u.pathname + u.search);
  const ok = (b) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(b)) });
  const fail = (s, m) => ({ ok: false, status: s, json: async () => ({ error: m }) });
  if (u.pathname === '/api/public/units') return ok(UNITS);
  if (u.pathname.startsWith('/api/public/unit/')) return ok(UNITS[Number(u.pathname.split('/').pop()) - 1]);
  if (anon && u.pathname === '/api/auth/me') return fail(401, 'Please sign in');
  const body = (opts.method && opts.method !== 'GET') ? { ok: true, id: 1, ref: 'TR-TEST', sku: 'X', new_qty: 1, prev_qty: 0, total: 0 } : F[u.pathname];
  if (body === undefined || body.__status) return fail(body?.__status || 404, body?.error || 'no fixture for ' + u.pathname);
  return ok(body);
};`);
fs.writeFileSync(path.join(out, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="../../../public/css/app.css"></head><body><div id="app"></div><div id="toasts"></div>
<script src="fixtures.js"></script><script src="shim.js"></script><script src="bundle.js"></script></body></html>`);
console.log('built test/ui/out');
