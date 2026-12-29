// End-to-end check of the unit-to-unit "send stock" flow over real HTTP, using a COPY of the seeded demo DB.
// Usage: node test/e2e-send-transfer.mjs   (run `npm run seed` first)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-send-'));
fs.copyFileSync('data/inventory.db', path.join(tmp, 'e2e.db'));
process.env.DB_PATH = path.join(tmp, 'e2e.db'); process.env.BACKUP_DIR = path.join(tmp, 'b');
const { createServer } = await import('../server/index.js');
const db = await import('../server/db.js');
const server = createServer(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const client = () => { const c = { cookie: '', async call(m, u, b) { const r = await fetch(base + u, { method: m, headers: { ...(b ? { 'Content-Type': 'application/json' } : {}), Cookie: c.cookie }, body: b ? JSON.stringify(b) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0]; return { status: r.status, json: await r.json().catch(() => null) }; },
  get: (u) => c.call('GET', u), post: (u, b = {}) => c.call('POST', u, b) }; return c; };
const login = async (email, password, portal, unit_id) => { const c = client(); const r = await c.post('/api/auth/login', { email, password, portal, unit_id }); assert.equal(r.status, 200, `login ${email}`); return c; };
const admin = await login('owner@luxehome.test', 'Admin@12345', 'admin');
const u = {}; for (let i = 1; i <= 5; i++) u[i] = await login(`unit${i}@luxehome.test`, 'Branch@12345', 'unit', i);
const staff1 = await login('staff1@luxehome.test', 'Staff@12345', 'unit', 1);
let n = 0; const step = (m) => console.log(`  ✔ ${String(++n).padStart(2)}. ${m}`);

// Unit 1 sends two product lines to Unit 4
const rows = (await db.all(`SELECT variant_id AS v, qty, (SELECT sku FROM product_variants WHERE id=variant_id) AS sku FROM branch_inventory WHERE branch_id=1 AND qty>=6 ORDER BY qty DESC LIMIT 2`));
const [A, B] = rows;
const qty = async (v, b) => (await db.get('SELECT qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', v, b)).qty;
const sys = async (v) => (await db.get('SELECT SUM(qty) AS q FROM branch_inventory WHERE variant_id=?', v)).q;
const kpi = async () => (await admin.get('/api/dashboard')).json.kpis;
console.log(`Sending ${A.sku} x4 and ${B.sku} x2 from Unit 1 to Unit 4`);
const a1 = await qty(A.v, 1), a4 = await qty(A.v, 4), b1 = await qty(B.v, 1), b4 = await qty(B.v, 4), totA = await sys(A.v), totB = await sys(B.v); const k0 = await kpi();
const items = [{ variant_id: A.v, qty: 4 }, { variant_id: B.v, qty: 2 }];

// --- who may send
assert.equal((await staff1.post('/api/transfers', { mode: 'send', to_branch_id: 4, items })).status, 403); step('staff cannot send stock (manager-only)');
assert.equal((await u[1].post('/api/transfers', { mode: 'send', from_branch_id: 2, to_branch_id: 4, items })).status, 403); step('a manager cannot send from a different unit');
assert.equal((await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 1, items })).status, 400); step('cannot send to your own unit');
assert.equal((await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 99, items })).status, 404); step('unknown destination rejected');
assert.equal((await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 4, items: [{ variant_id: A.v, qty: 0 }] })).status, 400); step('zero quantity rejected');
assert.equal((await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 4, items: [items[0], items[0]] })).status, 400); step('duplicate product lines rejected');

// --- create
const c = await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 4, items, note: 'E2E send', request_id: 'send-1' });
assert.equal(c.status, 200); const id = c.json.id; step(`Unit 1 creates the transfer ${c.json.ref}`);
assert.equal((await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 4, items, request_id: 'send-1' })).json.replayed, true); step('retry with the same request_id does not duplicate it');
let t = (await u[1].get(`/api/transfers/${id}`)).json;
assert.equal(t.status, 'approved'); assert.equal(t.from_branch_id, 1); assert.equal(t.to_branch_id, 4); assert.equal(t.approved_by_name, 'Unit 1 Manager'); step('starts as APPROVED, approved by the sending manager');
assert.deepEqual(t.events.map((e) => e.status), ['pending', 'approved']); step('history already shows pending → approved');
assert.equal(await qty(A.v, 1), a1); assert.equal(await qty(A.v, 4), a4); assert.equal(await qty(B.v, 1), b1); step('no stock moves on creation');
let k = await kpi(); assert.equal(k.reserved, k0.reserved + 6); assert.equal(k.available_stock, k.total_qty - k.reserved); step('6 units reserved (available stock drops, on-hand unchanged)');
assert.ok((await u[4].get('/api/notifications')).json.items.some((x) => x.type === 'transfer_approved' && x.title.includes(c.json.ref))); step('Unit 4 is notified of the incoming transfer');
assert.equal((await u[4].get(`/api/transfers/${id}`)).status, 200); assert.equal((await u[2].get(`/api/transfers/${id}`)).status, 404); assert.equal((await u[3].get('/api/transfers')).json.some((x) => x.id === id), false); step('visible to Unit 1 and Unit 4 only; Units 2/3 cannot see it');
const recv = (await u[4].get(`/api/transfers/${id}`)).json; assert.ok(recv.items.every((i) => i.source_qty === null && i.dest_qty !== null)); step('receiver sees its own stock levels but not the sender\'s');

// --- state machine guards before dispatch
assert.equal((await u[4].post(`/api/transfers/${id}/dispatch`)).status, 403); step('receiver cannot dispatch');
assert.equal((await u[2].post(`/api/transfers/${id}/dispatch`)).status, 404); step('unrelated unit cannot dispatch');
assert.equal((await u[4].post(`/api/transfers/${id}/receive`)).status, 409); step('cannot receive before dispatch');
assert.equal((await u[1].post(`/api/transfers/${id}/approve`)).status, 409); step('cannot approve twice (already approved)');
assert.equal((await staff1.post(`/api/transfers/${id}/dispatch`)).status, 403); step('sending unit\'s staff cannot dispatch');

// --- dispatch
assert.equal((await u[1].post(`/api/transfers/${id}/dispatch`)).status, 200); step('Unit 1 manager dispatches');
assert.equal(await qty(A.v, 1), a1 - 4); assert.equal(await qty(B.v, 1), b1 - 2); assert.equal(await qty(A.v, 4), a4); assert.equal(await qty(B.v, 4), b4); step('stock leaves Unit 1; Unit 4 unchanged');
assert.equal(await sys(A.v), totA - 4); assert.equal(await sys(B.v), totB - 2); step('the 6 units are "in transit": counted in no unit');
k = await kpi(); assert.equal(k.in_transit, k0.in_transit + 6); assert.equal(k.reserved, k0.reserved); step('dashboard: +6 in transit, reservation released');
assert.equal((await u[1].post(`/api/transfers/${id}/dispatch`)).status, 409); assert.equal(await qty(A.v, 1), a1 - 4); step('double dispatch rejected, no second deduction');
assert.equal((await u[1].post(`/api/transfers/${id}/cancel`)).status, 409); assert.equal((await u[4].post(`/api/transfers/${id}/cancel`)).status, 409); step('dispatched transfer cannot be cancelled by either side');
assert.ok((await u[4].get('/api/notifications')).json.items.some((x) => x.type === 'transfer_dispatched')); step('Unit 4 gets a "confirm receipt" notification');

// --- receive
assert.equal((await u[1].post(`/api/transfers/${id}/receive`)).status, 403); step('sender cannot confirm its own delivery');
assert.equal((await u[3].post(`/api/transfers/${id}/receive`)).status, 404); step('unrelated unit cannot confirm receipt');
assert.equal((await u[4].post(`/api/transfers/${id}/receive`)).status, 200); step('Unit 4 confirms receipt');
assert.equal(await qty(A.v, 4), a4 + 4); assert.equal(await qty(B.v, 4), b4 + 2); assert.equal(await qty(A.v, 1), a1 - 4); step('Unit 4 gains exactly what Unit 1 lost');
assert.equal(await sys(A.v), totA); assert.equal(await sys(B.v), totB); step('system-wide totals restored: nothing lost or double counted');
assert.equal((await u[4].post(`/api/transfers/${id}/receive`)).status, 409); assert.equal(await qty(A.v, 4), a4 + 4); step('double receive rejected');
assert.equal((await kpi()).in_transit, k0.in_transit); step('in-transit back to baseline');
assert.ok((await u[1].get('/api/notifications')).json.items.some((x) => x.type === 'transfer_received')); step('Unit 1 is told the delivery was received');

// --- records
t = (await admin.get(`/api/transfers/${id}`)).json;
assert.equal(t.status, 'received'); assert.deepEqual(t.events.map((e) => e.status), ['pending', 'approved', 'dispatched', 'received']); step('final history: pending → approved → dispatched → received');
const tx = (await db.all('SELECT type, branch_id, variant_id, qty_change, prev_qty, new_qty, user_id FROM inventory_transactions WHERE transfer_id=? ORDER BY id', id));
assert.equal(tx.length, 4); assert.equal(tx.filter((x) => x.type === 'TRANSFER_OUT' && x.branch_id === 1).length, 2); assert.equal(tx.filter((x) => x.type === 'TRANSFER_IN' && x.branch_id === 4).length, 2);
assert.ok(tx.every((x) => x.new_qty === x.prev_qty + x.qty_change)); step('ledger: 2 TRANSFER_OUT (Unit 1) + 2 TRANSFER_IN (Unit 4), each with correct before/after');
const log = (await admin.get('/api/activity?action=transfer')).json.filter((x) => x.entity_id === c.json.ref).map((x) => x.action).reverse();
assert.deepEqual(log, ['transfer.send_created', 'transfer.approved', 'transfer.dispatched', 'transfer.received']); step('audit log: send_created, approved, dispatched, received');
const stockLog = (await admin.get('/api/activity?action=stock.transfer')).json.filter((x) => x.details?.includes(c.json.ref));
assert.equal(stockLog.length, 4); assert.ok(stockLog.every((x) => x.prev_qty != null && x.new_qty != null && x.user_name)); step('audit log has per-item stock changes with previous/new quantity and user');
const bad = (await db.get(`SELECT COUNT(*) AS c FROM branch_inventory bi WHERE qty <> COALESCE((SELECT SUM(qty_change) FROM inventory_transactions t WHERE t.variant_id=bi.variant_id AND t.branch_id=bi.branch_id),0)`)).c;
assert.equal(bad, 0); step('ledger equals on-hand stock for every item in the database');

// --- failure paths
const big = (await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 5, items: [{ variant_id: A.v, qty: await qty(A.v, 1) + 25 }] })).json.id;
const before = await qty(A.v, 1); const d = await u[1].post(`/api/transfers/${big}/dispatch`);
assert.equal(d.status, 409); assert.match(d.json.error, /Insufficient/); assert.equal(await qty(A.v, 1), before); assert.equal((await u[1].get(`/api/transfers/${big}`)).json.status, 'approved'); step('dispatch of more than is on hand fails cleanly; stays approved; nothing deducted');
const multi = (await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 5, items: [{ variant_id: B.v, qty: 1 }, { variant_id: A.v, qty: await qty(A.v, 1) + 25 }] })).json.id;
const bb = await qty(B.v, 1); assert.equal((await u[1].post(`/api/transfers/${multi}/dispatch`)).status, 409); assert.equal(await qty(B.v, 1), bb);
assert.equal((await db.get('SELECT COUNT(*) AS c FROM inventory_transactions WHERE transfer_id=?', multi)).c, 0); step('multi-line dispatch is all-or-nothing: the first line is rolled back when a later line fails');
// stock sold while the transfer waits: dispatch must re-check
const solid = (await u[1].post('/api/transfers', { mode: 'send', to_branch_id: 3, items: [{ variant_id: B.v, qty: await qty(B.v, 1) }] })).json.id;
await u[1].post('/api/stock/out', { reason: 'sale', invoice_no: 'E2E-SOLD-1', items: [{ variant_id: B.v, qty: 1 }] });
assert.equal((await u[1].post(`/api/transfers/${solid}/dispatch`)).status, 409); step('stock sold after creation is respected: dispatch re-validates availability');
// cancel by the sender before dispatch
const cx = await u[1].post(`/api/transfers/${big}/cancel`);
assert.equal(cx.status, 200, `sender should be able to cancel its own approved send (got ${cx.status}: ${cx.json?.error})`); step('sender can cancel its own send before dispatch');
assert.equal((await u[1].post(`/api/transfers/${big}/dispatch`)).status, 409); step('cancelled transfer cannot be dispatched');
assert.equal((await u[5].post(`/api/transfers/${multi}/cancel`)).status, 200); step('receiver can decline an incoming approved transfer by cancelling it');
// admin
const adm = await admin.post('/api/transfers', { mode: 'send', from_branch_id: 2, to_branch_id: 3, items: [{ variant_id: A.v, qty: 1 }] }); assert.equal(adm.status, 200); step('admin can create a send between any two units');

console.log(`\nAll ${n} checks passed.`);
server.close();
await db.closeDb();
