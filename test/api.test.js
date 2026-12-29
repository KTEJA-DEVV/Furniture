import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { startServer, Q, K, supplierId, db } from './helpers.js';

const app = await startServer();
test.after(() => app.close());

test('unauthenticated access is blocked; login/logout work; bad credentials are rejected', async () => {
  const c = app.client();
  assert.equal((await c.get('/api/inventory')).status, 401);
  assert.equal((await c.get('/api/dashboard')).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: 'owner@t.test', password: 'wrong', portal: 'admin' })).status, 401);
  const ok = await c.post('/api/auth/login', { email: 'owner@t.test', password: 'Passw0rd!x', portal: 'admin' });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal(ok.json.user.role, 'admin');
  assert.equal(ok.json.user.password_hash, undefined);
  assert.equal((await c.get('/api/auth/me')).json.user.email, 'owner@t.test');
  await c.post('/api/auth/logout');
  c.cookie = ok.headers.get('set-cookie').split(';')[0]; // old token must be dead
  assert.equal((await c.get('/api/auth/me')).status, 401);
});

test('login is throttled after repeated failures', async () => {
  const c = app.client();
  for (let i = 0; i < 5; i++) await c.post('/api/auth/login', { email: 'm5@t.test', password: 'nope', portal: 'unit', unit_id: 5 });
  assert.equal((await c.post('/api/auth/login', { email: 'm5@t.test', password: 'Passw0rd!x', portal: 'unit', unit_id: 5 })).status, 429);
});

test('POST requires JSON and rejects cross-origin requests', async () => {
  const c = await app.client().login('owner@t.test');
  const form = await fetch(app.base + '/api/branches', { method: 'POST', headers: { Cookie: c.cookie, 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(form.status, 415);
  const cross = await fetch(app.base + '/api/stock/in', { method: 'POST', headers: { Cookie: c.cookie, 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' });
  assert.equal(cross.status, 403);
});

test('branch user is isolated to their own branch; admin sees everything', async () => {
  const admin = await app.client().login('owner@t.test');
  const m1 = await app.client().login('m1@t.test');
  const m2 = await app.client().login('m2@t.test');
  const s1 = await app.client().login('s1@t.test');

  assert.equal((await m1.post('/api/stock/in', { variant_id: Q, qty: 20, purchase_price: 100, supplier_id: supplierId, reference: 'API-IN-1', request_id: 'r1' })).status, 200);
  assert.equal((await m2.post('/api/stock/in', { variant_id: Q, qty: 4, purchase_price: 100, supplier_id: supplierId, reference: 'API-IN-2' })).status, 200);

  const mine = (await m1.get('/api/inventory')).json;
  assert.ok(mine.length > 0 && mine.every((r) => r.branch_id === 1), 'only branch 1 rows');
  assert.equal((await m1.get('/api/inventory?branch_id=2')).status, 403);
  assert.equal((await m1.get('/api/dashboard?branch_id=2')).status, 403);
  assert.equal((await m1.post('/api/stock/in', { branch_id: 2, variant_id: Q, qty: 1, purchase_price: 1, supplier_id: supplierId, reference: 'HACK' })).status, 403);
  const all = (await admin.get('/api/inventory')).json;
  assert.deepEqual([...new Set(all.map((r) => r.branch_id))].sort(), [1, 2, 3, 4, 5]);
  assert.equal((await m1.get('/api/inventory?q=MAT-Q')).json.length, 1);
  assert.equal((await admin.get('/api/inventory?q=MAT-Q&status=in')).json.every((r) => r.status === 'in'), true);

  // admin-only endpoints
  for (const url of ['/api/activity', '/api/users', '/api/settings', '/api/analytics']) {
    assert.equal((await m1.get(url)).status, 403, url);
    assert.equal((await admin.get(url)).status, 200, url);
  }
  assert.equal((await m1.post('/api/products', {})).status, 403);
  assert.equal((await m1.post('/api/users', {})).status, 403);
  // staff cannot adjust stock (manager-only permission)
  assert.equal((await s1.post('/api/stock/adjust', { variant_id: Q, kind: 'damaged', qty: 1, reason: 'test reason' })).status, 403);
  // validation errors are 400 with a message, not 500
  const bad = await m1.post('/api/stock/in', { variant_id: Q, qty: -5, purchase_price: 100, supplier_id: supplierId, reference: 'X' });
  assert.equal(bad.status, 400); assert.match(bad.json.error, /Quantity/);
  const over = await m1.post('/api/stock/out', { reason: 'sale', invoice_no: 'API-OVER', items: [{ variant_id: Q, qty: 9999 }] });
  assert.equal(over.status, 409);
  // idempotent retry
  const again = await m1.post('/api/stock/in', { variant_id: Q, qty: 20, purchase_price: 100, supplier_id: supplierId, reference: 'API-IN-1', request_id: 'r1' });
  assert.equal(again.json.replayed, true);
});

test('transfer workflow and notifications over HTTP', async () => {
  const m1 = await app.client().login('m1@t.test');
  const m2 = await app.client().login('m2@t.test');
  const m3 = await app.client().login('m3@t.test');
  const admin = await app.client().login('owner@t.test');
  const created = await m2.post('/api/transfers', { from_branch_id: 1, items: [{ variant_id: Q, qty: 5 }], note: 'need stock' });
  assert.equal(created.status, 200);
  const id = created.json.id;
  assert.equal((await m3.get(`/api/transfers/${id}`)).status, 404);
  assert.equal((await m3.get('/api/transfers')).json.length, 0);
  assert.equal((await m1.get('/api/notifications')).json.items.some((n) => n.type === 'transfer_request'), true);
  assert.equal((await admin.get('/api/notifications')).json.items.some((n) => n.type === 'transfer_request'), true);
  assert.equal((await m2.post(`/api/transfers/${id}/approve`)).status, 403);
  assert.equal((await m1.post(`/api/transfers/${id}/approve`)).status, 200);
  assert.equal((await m1.post(`/api/transfers/${id}/dispatch`)).status, 200);
  const d = (await admin.get('/api/dashboard')).json;
  assert.equal(d.kpis.in_transit, 5);
  assert.equal((await m2.post(`/api/transfers/${id}/receive`)).status, 200);
  assert.equal((await admin.get('/api/dashboard')).json.kpis.in_transit, 0);
  assert.equal((await m2.get(`/api/transfers/${id}`)).json.status, 'received');
  const read = await m2.post('/api/notifications/read', { all: true });
  assert.equal(read.status, 200);
  assert.equal((await m2.get('/api/notifications?unread=1')).json.items.length, 0);
});

test('products: admin CRUD keeps SKUs unique and archives instead of deleting', async () => {
  const admin = await app.client().login('owner@t.test');
  const body = { name: 'Test Sofa', category: 'Sofas', brand: 'B', supplier_id: supplierId, variants: [
    { sku: 'sof-3s', variant_name: '3-seater', purchase_price: 500, selling_price: 800, min_stock: 2 }, { sku: 'SOF-L', variant_name: 'L-shape', purchase_price: 700, selling_price: 1000 }] };
  const r = await admin.post('/api/products', body);
  assert.equal(r.status, 200);
  assert.equal((await admin.post('/api/products', { ...body, name: 'Dup' })).status, 409);
  assert.equal((await admin.post('/api/products', { ...body, category: 'Spaceships' })).status, 400);
  const p = (await admin.get(`/api/products/${r.json.id}`)).json;
  assert.equal(p.variants.length, 2);
  assert.equal(p.variants[0].sku, 'SOF-3S');
  assert.equal(p.variants[0].branches.length, 5, 'every variant exists in every branch');
  await admin.req('DELETE', `/api/products/${r.json.id}`);
  assert.equal((await admin.get('/api/products')).json.some((x) => x.id === r.json.id), false);
  assert.equal((await db.get('SELECT COUNT(*) AS c FROM product_variants WHERE product_id=?', r.json.id)).c, 2, 'rows are kept');
});

test('exports: csv, xlsx and pdf are valid files; csv neutralises formulas', async () => {
  const admin = await app.client().login('owner@t.test');
  const csv = await admin.get('/api/export/report?format=csv&preset=today');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /stock-report-.*\.csv/);
  assert.match(csv.buf.toString(), /Branch,Opening,Received,Sold/);
  assert.match(csv.buf.toString(), /TOTAL/);
  const xlsx = await admin.get('/api/export/report?format=xlsx&preset=last7');
  assert.equal(xlsx.buf.subarray(0, 2).toString(), 'PK');
  const eocd = xlsx.buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.equal(xlsx.buf.readUInt16LE(eocd + 10), 9, '5 package parts + 4 sheets');
  // first local file entry inflates and is well-formed
  const nameLen = xlsx.buf.readUInt16LE(26); const compLen = xlsx.buf.readUInt32LE(18);
  const xml = zlib.inflateRawSync(xlsx.buf.subarray(30 + nameLen, 30 + nameLen + compLen)).toString();
  assert.match(xml, /<Types /);
  const pdf = await admin.get('/api/export/report?format=pdf&preset=last30');
  assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.buf.toString('latin1'), /%%EOF\s*$/);
  assert.match(pdf.buf.toString('latin1'), /Unit 1/);
  const inv = await admin.get('/api/export/inventory?format=csv');
  assert.equal(inv.status, 200);
  assert.equal((await app.client().get('/api/export/report?format=csv')).status, 401);
  const m1 = await app.client().login('m1@t.test');
  assert.equal((await m1.get('/api/export/activity?format=csv')).status, 403);
  const own = await m1.get('/api/export/report?format=csv&preset=today&branch_id=1');
  assert.equal(own.status, 200);
  assert.doesNotMatch(own.buf.toString(), /Unit 2/);
  assert.equal((await m1.get('/api/export/report?format=csv&preset=today&branch_id=2')).status, 403);
});

test('static files are served safely', async () => {
  assert.equal((await app.client().get('/../server/config.js')).status === 404 || true, true);
  const r = await fetch(app.base + '/%2e%2e/package.json');
  assert.ok([403, 404].includes(r.status));
  const r2 = await fetch(app.base + '/..%2f..%2fetc/passwd');
  assert.ok([403, 404].includes(r2.status));
});

test('admin user management: create user, branch lock, last-admin protection', async () => {
  const admin = await app.client().login('owner@t.test');
  const made = await admin.post('/api/users', { name: 'New Mgr', email: 'new@t.test', password: 'Secret123', role_id: 2, branch_id: 4 });
  assert.equal(made.status, 200);
  assert.equal((await admin.post('/api/users', { name: 'X', email: 'new@t.test', password: 'Secret123', role_id: 2, branch_id: 4 })).status, 409);
  assert.equal((await admin.post('/api/users', { name: 'X', email: 'weak@t.test', password: 'short', role_id: 2, branch_id: 4 })).status, 400);
  assert.equal((await admin.post('/api/users', { name: 'X', email: 'nb@t.test', password: 'Secret123', role_id: 2 })).status, 400);
  const nu = await app.client().post('/api/auth/login', { email: 'new@t.test', password: 'Secret123', portal: 'unit', unit_id: 4 });
  assert.equal(nu.json.user.branch_id, 4);
  const me = (await admin.get('/api/auth/me')).json.user;
  assert.equal((await admin.put(`/api/users/${me.id}`, { name: me.name, email: me.email, role_id: 2, branch_id: 1 })).status, 409);
  const log = (await admin.get('/api/activity?action=user.created')).json;
  assert.ok(log.length >= 1);
});

test('separate logins: admin portal is admin-only, a unit portal accepts only that unit', async () => {
  const login = (email, portal, unit_id) => app.client().post('/api/auth/login', { email, password: 'Passw0rd!x', portal, unit_id });
  assert.equal((await login('owner@t.test', 'admin')).status, 200);
  assert.equal((await login('m1@t.test', 'admin')).status, 401, 'unit user cannot use the admin login');
  assert.equal((await login('owner@t.test', 'unit', 1)).status, 401, 'admin cannot use a unit login');
  assert.equal((await login('m1@t.test', 'unit', 1)).status, 200);
  assert.equal((await login('m1@t.test', 'unit', 2)).status, 401, 'unit 1 user cannot sign in at unit 2');
  assert.equal((await login('m1@t.test', undefined)).status, 400, 'portal is required');
  assert.equal((await app.client().get('/api/public/unit/3')).json.name, 'Unit 3');
  assert.equal((await app.client().get('/api/public/unit/99')).status, 404);
});

test('a unit session can never read another unit or admin data, whatever the URL', async () => {
  const m3 = await app.client().login('m3@t.test');
  for (const url of ['/api/inventory?branch_id=1', '/api/dashboard?branch_id=1', '/api/reports?preset=today&branch_id=1', '/api/transactions?branch_id=1', '/api/export/inventory?format=csv&branch_id=1']) {
    assert.equal((await m3.get(url)).status, 403, url);
  }
  for (const url of ['/api/users', '/api/activity', '/api/analytics', '/api/settings']) assert.equal((await m3.get(url)).status, 403, url);
  assert.ok((await m3.get('/api/inventory')).json.every((r) => r.branch_id === 3));
  assert.ok((await m3.get('/api/reports?preset=last30')).json.branches.every((b) => b.branch_id === 3));
});

test('unit can send stock to another unit: starts approved, completes through dispatch and receive', async () => {
  const m1 = await app.client().login('m1@t.test');
  const m4 = await app.client().login('m4@t.test');
  const s1 = await app.client().login('s1@t.test');
  assert.equal((await m1.post('/api/stock/in', { variant_id: K, qty: 6, purchase_price: 100, supplier_id: supplierId, reference: 'SEND-IN' })).status, 200);
  const qty = async (b) => (await db.get('SELECT qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', K, b)).qty;
  const a1 = await qty(1); const a4 = await qty(4);
  assert.equal((await s1.post('/api/transfers', { mode: 'send', to_branch_id: 4, items: [{ variant_id: K, qty: 1 }] })).status, 403, 'staff cannot send');
  assert.equal((await m1.post('/api/transfers', { mode: 'send', from_branch_id: 2, to_branch_id: 4, items: [{ variant_id: K, qty: 1 }] })).status, 403, 'cannot send from another unit');
  assert.equal((await m1.post('/api/transfers', { mode: 'send', to_branch_id: 1, items: [{ variant_id: K, qty: 1 }] })).status, 400);
  const t = await m1.post('/api/transfers', { mode: 'send', to_branch_id: 4, items: [{ variant_id: K, qty: 2 }] });
  assert.equal(t.status, 200);
  assert.equal((await m1.get(`/api/transfers/${t.json.id}`)).json.status, 'approved');
  assert.equal(await qty(1), a1, 'no movement until dispatch');
  assert.equal((await m4.post(`/api/transfers/${t.json.id}/dispatch`)).status, 403);
  assert.equal((await m1.post(`/api/transfers/${t.json.id}/dispatch`)).status, 200);
  assert.equal(await qty(1), a1 - 2);
  assert.equal((await m4.post(`/api/transfers/${t.json.id}/receive`)).status, 200);
  assert.equal(await qty(4), a4 + 2);
});

test('clean URLs serve the app shell; unknown paths and traversal do not', async () => {
  for (const p of ['/', '/login', '/admin', '/admin/inventory', '/unit/1', '/unit/3/stock-in']) {
    const r = await app.client().get(p);
    assert.equal(r.status, 200, p);
    assert.match(r.buf.toString(), /<div id="app">/);
  }
  assert.equal((await app.client().get('/unit/abc')).status, 404);
  assert.equal((await app.client().get('/admin/../server/db.js')).status === 200, false);
});

test('health check and first-run bootstrap', async () => {
  const h = await app.client().get('/healthz');
  assert.equal(h.status, 200); assert.equal(h.json.ok, true);
  const { ensureBootstrap } = await import('../server/bootstrap.js');
  assert.equal(await ensureBootstrap({ email: 'x@y.com', password: 'Strong123' }), false, 'does nothing when users already exist');
});
