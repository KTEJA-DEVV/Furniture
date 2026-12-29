// End-to-end transfer check over real HTTP against a COPY of the seeded demo DB.
// Usage: node test/e2e-transfer.mjs   (run `npm run seed` first)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
fs.copyFileSync('data/inventory.db', path.join(tmp, 'e2e.db'));
process.env.DB_PATH = path.join(tmp, 'e2e.db'); process.env.BACKUP_DIR = path.join(tmp, 'b');
const { createServer } = await import('../server/index.js');
const db = await import('../server/db.js');
const server = createServer(); await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const client = () => { const c = { cookie: '', async call(m, u, b) { const r = await fetch(base + u, { method: m, headers: { ...(b ? { 'Content-Type': 'application/json' } : {}), Cookie: c.cookie }, body: b ? JSON.stringify(b) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0]; return { status: r.status, json: await r.json().catch(() => null) }; },
  get: (u) => c.call('GET', u), post: (u, b = {}) => c.call('POST', u, b) }; return c; };
const login = async (e, p) => { const c = client(); const m = e.match(/^unit(\d)|^staff(\d)/); const unit = m && (m[1] || m[2]); assert.equal((await c.post('/api/auth/login', { email: e, password: p, portal: unit ? 'unit' : 'admin', unit_id: unit ? Number(unit) : undefined })).status, 200); return c; };
const admin = await login('owner@luxehome.test', 'Admin@12345');
const u = {}; for (let i = 1; i <= 5; i++) u[i] = await login(`unit${i}@luxehome.test`, 'Branch@12345');
const staff = await login('staff2@luxehome.test', 'Staff@12345');
let n = 0; const step = (m) => console.log(`  ✔ ${String(++n).padStart(2)}. ${m}`);

// pick a variant: Unit 1 has plenty, Unit 2 has little
const row = (await db.get(`SELECT a.variant_id AS v, a.qty AS q1, b.qty AS q2, s.sku FROM branch_inventory a JOIN branch_inventory b ON a.variant_id=b.variant_id AND b.branch_id=2
  JOIN product_variants s ON s.id=a.variant_id WHERE a.branch_id=1 AND a.qty>=8 ORDER BY b.qty LIMIT 1`));
const V = row.v; const qty = async (b) => (await db.get('SELECT qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', V, b)).qty;
const system = async () => (await db.get('SELECT SUM(qty) AS q FROM branch_inventory WHERE variant_id=?', V)).q;
const transit = async () => (await admin.get('/api/dashboard')).json.kpis;
console.log(`Variant ${row.sku}: Unit 1 has ${row.q1}, Unit 2 has ${row.q2}`);
const s1 = await qty(1), s2 = await qty(2), total = await system(), k0 = await transit();

// 1 request
const c = await u[2].post('/api/transfers', { from_branch_id: 1, items: [{ variant_id: V, qty: 5 }], note: 'E2E test', request_id: 'e2e-1' });
assert.equal(c.status, 200); const id = c.json.id; step(`Unit 2 requests 5 units from Unit 1 (${c.json.ref})`);
assert.equal((await u[2].post('/api/transfers', { from_branch_id: 1, items: [{ variant_id: V, qty: 5 }], request_id: 'e2e-1' })).json.replayed, true); step('retrying the same request does not create a second transfer');
assert.equal(await qty(1), s1); assert.equal(await qty(2), s2); step('request moves no stock');
assert.ok((await u[1].get('/api/notifications')).json.items.some((x) => x.type === 'transfer_request' && x.title.includes(c.json.ref))); step('Unit 1 is notified');
assert.ok((await admin.get('/api/notifications')).json.items.some((x) => x.title.includes(c.json.ref))); step('admin is notified');
assert.equal((await u[3].get(`/api/transfers/${id}`)).status, 404); step('Unit 3 cannot see the transfer');

// 2 guarded transitions
assert.equal((await u[2].post(`/api/transfers/${id}/approve`)).status, 403); step('requester cannot approve its own request');
assert.equal((await u[1].post(`/api/transfers/${id}/dispatch`)).status, 409); step('cannot dispatch before approval');
assert.equal((await u[2].post(`/api/transfers/${id}/receive`)).status, 409); step('cannot receive before dispatch');
assert.equal((await staff.post(`/api/transfers/${id}/approve`)).status, 403); step('staff (no transfer.manage) cannot approve');

// 3 approve
assert.equal((await u[1].post(`/api/transfers/${id}/approve`)).status, 200); step('Unit 1 manager approves');
assert.equal((await u[1].post(`/api/transfers/${id}/approve`)).status, 409); step('double approve rejected');
assert.equal(await qty(1), s1); const k1 = await transit(); assert.equal(k1.reserved, k0.reserved + 5); assert.equal(k1.available_stock, k1.total_qty - k1.reserved); step('approval reserves 5 units (available stock drops) but on-hand is unchanged');
assert.ok((await u[2].get('/api/notifications')).json.items.some((x) => x.type === 'transfer_approved')); step('Unit 2 is notified of approval');

// 4 dispatch
assert.equal((await u[2].post(`/api/transfers/${id}/dispatch`)).status, 403); step('destination cannot dispatch');
assert.equal((await u[1].post(`/api/transfers/${id}/dispatch`)).status, 200); step('Unit 1 dispatches');
assert.equal(await qty(1), s1 - 5); assert.equal(await qty(2), s2); assert.equal(await system(), total - 5); step('stock leaves Unit 1; destination unchanged; 5 units in transit');
assert.equal((await u[1].post(`/api/transfers/${id}/dispatch`)).status, 409); assert.equal(await qty(1), s1 - 5); step('double dispatch rejected, no second deduction');
assert.equal((await u[2].post(`/api/transfers/${id}/cancel`)).status, 409); step('dispatched transfer cannot be cancelled');
const k2 = await transit(); assert.equal(k2.in_transit, k0.in_transit + 5); assert.equal(k2.reserved, k0.reserved); step('dashboard shows +5 in transit and reservation released');
assert.ok((await u[2].get('/api/notifications')).json.items.some((x) => x.type === 'transfer_dispatched')); step('Unit 2 gets a pending-receipt notification');

// 5 receive
assert.equal((await u[1].post(`/api/transfers/${id}/receive`)).status, 403); step('source cannot confirm receipt');
assert.equal((await u[3].post(`/api/transfers/${id}/receive`)).status, 404); step('unrelated branch cannot confirm receipt');
assert.equal((await u[2].post(`/api/transfers/${id}/receive`)).status, 200); step('Unit 2 confirms receipt');
assert.equal(await qty(2), s2 + 5); assert.equal(await qty(1), s1 - 5); assert.equal(await system(), total); step('Unit 2 +5; system total back to original (nothing double counted)');
assert.equal((await u[2].post(`/api/transfers/${id}/receive`)).status, 409); assert.equal(await qty(2), s2 + 5); step('double receive rejected');
assert.equal((await transit()).in_transit, k0.in_transit); step('in-transit back to baseline');

// 6 history, ledger, audit
const t = (await u[2].get(`/api/transfers/${id}`)).json;
assert.equal(t.status, 'received'); assert.deepEqual(t.events.map((e) => e.status), ['pending', 'approved', 'dispatched', 'received']); step('history: pending → approved → dispatched → received');
const tx = (await db.all('SELECT type, branch_id, qty_change, prev_qty, new_qty FROM inventory_transactions WHERE transfer_id=? ORDER BY id', id));
assert.deepEqual(tx.map((x) => [x.type, x.branch_id, x.qty_change]), [['TRANSFER_OUT', 1, -5], ['TRANSFER_IN', 2, 5]]); step('ledger has exactly one TRANSFER_OUT (Unit 1) and one TRANSFER_IN (Unit 2)');
const log = (await admin.get('/api/activity?action=transfer')).json.filter((x) => x.entity_id === c.json.ref).map((x) => x.action);
assert.deepEqual(log.reverse(), ['transfer.requested', 'transfer.approved', 'transfer.dispatched', 'transfer.received']); step('audit log records every step with the acting user');
const bad = (await db.get(`SELECT COUNT(*) AS c FROM branch_inventory bi WHERE qty <> COALESCE((SELECT SUM(qty_change) FROM inventory_transactions t WHERE t.variant_id=bi.variant_id AND t.branch_id=bi.branch_id),0)`)).c;
assert.equal(bad, 0); step('ledger equals on-hand stock for every item in the database');

// 7 reject / cancel / insufficient-stock paths
const r1 = (await u[2].post('/api/transfers', { from_branch_id: 1, items: [{ variant_id: V, qty: 1 }] })).json.id;
assert.equal((await u[1].post(`/api/transfers/${r1}/reject`, { reason: '' })).status, 400); step('rejection requires a reason');
assert.equal((await u[1].post(`/api/transfers/${r1}/reject`, { reason: 'Reserved for a customer' })).status, 200);
assert.equal((await u[1].post(`/api/transfers/${r1}/approve`)).status, 409); assert.ok((await u[2].get('/api/notifications')).json.items.some((x) => x.type === 'transfer_rejected')); step('reject: terminal, requester notified');
const r2 = (await u[2].post('/api/transfers', { from_branch_id: 1, items: [{ variant_id: V, qty: 1 }] })).json.id;
assert.equal((await u[2].post(`/api/transfers/${r2}/cancel`)).status, 200); assert.equal((await u[1].post(`/api/transfers/${r2}/approve`)).status, 409); step('cancel by requester: terminal');
const r3 = (await u[2].post('/api/transfers', { from_branch_id: 1, items: [{ variant_id: V, qty: await qty(1) + 50 }] })).json.id;
assert.equal((await admin.post(`/api/transfers/${r3}/approve`)).status, 200);
const before = await qty(1); const d = await admin.post(`/api/transfers/${r3}/dispatch`);
assert.equal(d.status, 409); assert.match(d.json.error, /Insufficient/); assert.equal(await qty(1), before); assert.equal((await admin.get(`/api/transfers/${r3}`)).json.status, 'approved'); step('dispatch with insufficient stock fails; stays approved; nothing deducted');
assert.equal((await u[2].post('/api/transfers', { from_branch_id: 2, items: [{ variant_id: V, qty: 1 }] })).status, 400); step('cannot transfer from a branch to itself');
assert.equal((await u[2].post('/api/transfers', { from_branch_id: 1, to_branch_id: 3, items: [{ variant_id: V, qty: 1 }] })).status, 403); step('branch user cannot request on behalf of another branch');
assert.equal((await u[2].post('/api/transfers', { from_branch_id: 1, items: [{ variant_id: V, qty: 0 }] })).status, 400); step('zero quantity rejected');
const a = await admin.post('/api/transfers', { from_branch_id: 4, to_branch_id: 5, items: [{ variant_id: V, qty: 1 }] }); assert.equal(a.status, 200); step('admin can raise a transfer between any two branches');

console.log(`\nAll ${n} checks passed.`);
server.close();
await db.closeDb();
