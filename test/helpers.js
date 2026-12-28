import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// Each test file gets its own throwaway database (must be set before the server modules load).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'luxehome-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.BACKUP_DIR = path.join(dir, 'backups');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.BUSINESS_TZ = 'Asia/Kolkata';

const db = await import('../server/db.js');
const auth = await import('../server/auth.js');
const prod = await import('../server/services/products.js');
const { createServer } = await import('../server/index.js');

const now = new Date().toISOString();
for (let i = 1; i <= 5; i++) db.run('INSERT INTO branches (code,name,active,created_at) VALUES (?,?,1,?)', `U${i}`, `Unit ${i}`, now);
const mk = (name, email, role, branch) => db.run('INSERT INTO users (name,email,password_hash,role_id,branch_id,active,created_at) VALUES (?,?,?,?,?,1,?)',
  name, email, auth.hashPassword('Passw0rd!x'), role, branch, now);
mk('Owner', 'owner@t.test', 1, null);
for (let i = 1; i <= 5; i++) mk(`Mgr ${i}`, `m${i}@t.test`, 2, i);
mk('Staff 1', 's1@t.test', 3, 1);

export const userByEmail = (email) => auth.userFromToken(auth.login(email, 'Passw0rd!x', 'test', email.startsWith('owner') ? 'admin' : 'unit', db.get('SELECT branch_id FROM users WHERE email=?', email).branch_id).token);
export const admin = userByEmail('owner@t.test');
export const mgr = (n) => userByEmail(`m${n}@t.test`);

const sup = db.run("INSERT INTO suppliers (name, created_at) VALUES ('Acme Timber', ?)", now);
export const supplierId = Number(sup.lastInsertRowid);
const p = prod.createProduct(admin, { name: 'Test Mattress', category: 'Mattresses', brand: 'T', supplier_id: supplierId, variants: [
  { sku: 'MAT-Q', variant_name: 'Queen', purchase_price: 100, selling_price: 150, min_stock: 3 },
  { sku: 'MAT-K', variant_name: 'King', purchase_price: 120, selling_price: 180, min_stock: 3 }] });
export const variants = db.all('SELECT id, sku FROM product_variants WHERE product_id=? ORDER BY id', p.id);
export const Q = variants[0].id;
export const K = variants[1].id;
export { db };

export async function startServer() {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = (cookie = '') => {
    const c = {
      cookie,
      async req(method, url, body, headers = {}) {
        const res = await fetch(base + url, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(c.cookie ? { Cookie: c.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
        const sc = res.headers.get('set-cookie');
        if (sc) c.cookie = sc.split(';')[0];
        const buf = Buffer.from(await res.arrayBuffer());
        const type = res.headers.get('content-type') || '';
        return { status: res.status, headers: res.headers, buf, json: type.includes('json') ? JSON.parse(buf.toString()) : null };
      },
      get: (u) => c.req('GET', u), post: (u, b = {}) => c.req('POST', u, b), put: (u, b = {}) => c.req('PUT', u, b),
      async login(email) { const u = db.get('SELECT branch_id FROM users WHERE email=?', email);
        const r = await c.post('/api/auth/login', { email, password: 'Passw0rd!x', portal: u?.branch_id ? 'unit' : 'admin', unit_id: u?.branch_id }); if (r.status !== 200) throw new Error('login failed'); return c; },
    };
    return c;
  };
  return { server, base, client, close: () => server.close() };
}
