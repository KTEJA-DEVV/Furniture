import test from 'node:test';
import assert from 'node:assert/strict';
import { db, admin, mgr, Q, K, supplierId } from './helpers.js';
import * as inv from '../server/services/inventory.js';
import * as tr from '../server/services/transfers.js';
import * as rep from '../server/services/reports.js';
import { localDay, addDays } from '../server/services/common.js';

const qty = (v, b) => db.get('SELECT qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', v, b)?.qty ?? 0;
const ledgerOk = () => db.get(`SELECT COUNT(*) c FROM branch_inventory bi WHERE qty <> COALESCE((SELECT SUM(qty_change) FROM inventory_transactions t WHERE t.variant_id=bi.variant_id AND t.branch_id=bi.branch_id),0)`).c === 0;
const rejects = (fn, status, re) => assert.throws(fn, (e) => e.status === status && (!re || re.test(e.message)));
const stockIn = (user, b, o = {}) => inv.stockIn(user, { branch_id: b, variant_id: Q, qty: 10, purchase_price: 100, supplier_id: supplierId, reference: `INV-${Math.random()}`, ...o });

test('stock in increases quantity and writes a ledger row', () => {
  const r = stockIn(mgr(1), 1, { qty: 15 });
  assert.equal(r.new_qty, 15);
  assert.equal(qty(Q, 1), 15);
  const t = db.get('SELECT * FROM inventory_transactions WHERE id=?', r.id);
  assert.equal(t.type, 'STOCK_IN'); assert.equal(t.prev_qty, 0); assert.equal(t.new_qty, 15); assert.equal(t.user_id, mgr(1).id);
});

test('duplicate invoice reference for the same product and branch is rejected', () => {
  stockIn(mgr(1), 1, { reference: 'DUP-1' });
  const before = qty(Q, 1);
  rejects(() => stockIn(mgr(1), 1, { reference: 'dup-1' }), 409, /Duplicate/);
  assert.equal(qty(Q, 1), before);
});

test('negative stock is impossible: oversell is rejected and nothing changes', () => {
  const before = qty(Q, 1);
  rejects(() => inv.stockOut(mgr(1), { reason: 'sale', invoice_no: 'S-OVER', items: [{ variant_id: Q, qty: before + 1 }] }), 409, /Insufficient/);
  assert.equal(qty(Q, 1), before);
  assert.equal(db.get("SELECT COUNT(*) c FROM sales WHERE invoice_no='S-OVER'").c, 0, 'sale header must roll back too');
});

test('multi-line sale is atomic: a failing line rolls back earlier lines', () => {
  stockIn(mgr(2), 2, { qty: 5 });
  const before = qty(Q, 2);
  rejects(() => inv.stockOut(mgr(2), { reason: 'sale', invoice_no: 'S-ATOM', items: [{ variant_id: Q, qty: 1 }, { variant_id: K, qty: 1 }] }), 409);
  assert.equal(qty(Q, 2), before);
});

test('sale records invoice, deducts stock, and rejects a duplicate invoice', () => {
  const before = qty(Q, 1);
  const r = inv.stockOut(mgr(1), { reason: 'sale', invoice_no: 'S-1', customer_name: 'A', items: [{ variant_id: Q, qty: 2 }] });
  assert.equal(qty(Q, 1), before - 2);
  assert.equal(r.total, 300);
  rejects(() => inv.stockOut(mgr(1), { reason: 'sale', invoice_no: 'S-1', items: [{ variant_id: Q, qty: 1 }] }), 409, /Duplicate/);
  assert.equal(qty(Q, 1), before - 2);
});

test('request_id makes retries idempotent', () => {
  const user = mgr(1);
  const before = qty(Q, 1);
  const body = { request_id: 'abc-123', reason: 'sale', invoice_no: 'S-IDEM', items: [{ variant_id: Q, qty: 1 }] };
  const a = inv.withIdempotency(user, body.request_id, () => inv.stockOut(user, body));
  const b = inv.withIdempotency(user, body.request_id, () => inv.stockOut(user, body));
  assert.equal(b.replayed, true);
  assert.equal(a.sale_id, b.sale_id);
  assert.equal(qty(Q, 1), before - 1);
});

test('adjustments: damaged, returned and correction', () => {
  const b0 = qty(Q, 1);
  inv.adjustStock(mgr(1), { variant_id: Q, kind: 'damaged', qty: 1, reason: 'scratched' });
  inv.adjustStock(mgr(1), { variant_id: Q, kind: 'returned', qty: 2, reason: 'customer return' });
  assert.equal(qty(Q, 1), b0 + 1);
  inv.adjustStock(mgr(1), { variant_id: Q, kind: 'correction', new_qty: 4, reason: 'count' });
  assert.equal(qty(Q, 1), 4);
  rejects(() => inv.adjustStock(mgr(1), { variant_id: Q, kind: 'damaged', qty: 99, reason: 'too many' }), 409);
  rejects(() => inv.adjustStock(mgr(1), { variant_id: Q, kind: 'damaged', qty: 1, reason: '' }), 400);
});

test('branch user cannot operate on another branch', () => {
  rejects(() => stockIn(mgr(1), 2), 403);
  rejects(() => inv.adjustStock(mgr(1), { branch_id: 3, variant_id: Q, kind: 'damaged', qty: 1, reason: 'x y z' }), 403);
});

test('ledger is append-only', () => {
  assert.throws(() => db.run('UPDATE inventory_transactions SET qty_change = 5 WHERE id = 1'), /append-only/);
  assert.throws(() => db.run('DELETE FROM inventory_transactions'), /append-only/);
  assert.throws(() => db.run('DELETE FROM activity_logs'), /append-only/);
});

test('database refuses negative quantities even if application code is bypassed', () => {
  assert.throws(() => db.run('UPDATE branch_inventory SET qty = -1 WHERE variant_id=? AND branch_id=1', Q), /CHECK/);
});

test('low-stock and out-of-stock notifications fire once when crossing the threshold', () => {
  stockIn(mgr(3), 3, { qty: 5, variant_id: K });
  db.run('DELETE FROM notifications');
  inv.stockOut(mgr(3), { reason: 'sale', invoice_no: 'N-1', items: [{ variant_id: K, qty: 2 }] }); // 5 -> 3 (== min) low
  inv.stockOut(mgr(3), { reason: 'sale', invoice_no: 'N-2', items: [{ variant_id: K, qty: 1 }] }); // 3 -> 2, already low: no new alert
  const low = db.all("SELECT audience FROM notifications WHERE type='low_stock'");
  assert.deepEqual(low.map((n) => n.audience).sort(), ['admin', 'branch']);
  inv.stockOut(mgr(3), { reason: 'sale', invoice_no: 'N-3', items: [{ variant_id: K, qty: 2 }] });
  assert.equal(db.all("SELECT 1 FROM notifications WHERE type='out_of_stock'").length, 2);
});

test('transfer: stock is counted exactly once through the whole workflow', () => {
  stockIn(mgr(1), 1, { qty: 15, variant_id: K });
  const total = () => [1, 2, 3, 4, 5].reduce((a, b) => a + qty(K, b), 0);
  const base = total(); const s1 = qty(K, 1); const s2 = qty(K, 2);
  const t = tr.createTransfer(mgr(2), { from_branch_id: 1, items: [{ variant_id: K, qty: 5 }] });
  assert.equal(total(), base);
  tr.approveTransfer(mgr(1), t.id);
  assert.equal(total(), base, 'approval moves nothing');
  tr.dispatchTransfer(mgr(1), t.id);
  assert.equal(qty(K, 1), s1 - 5); assert.equal(qty(K, 2), s2, 'in transit: not yet at destination');
  assert.equal(total(), base - 5);
  rejects(() => tr.dispatchTransfer(mgr(1), t.id), 409); // second dispatch must fail
  tr.receiveTransfer(mgr(2), t.id);
  assert.equal(qty(K, 2), s2 + 5); assert.equal(total(), base);
  rejects(() => tr.receiveTransfer(mgr(2), t.id), 409);
  assert.equal(qty(K, 2), s2 + 5, 'no double count');
  const full = tr.getTransfer(mgr(2), t.id);
  assert.equal(full.status, 'received');
  assert.deepEqual(full.events.map((e) => e.status), ['pending', 'approved', 'dispatched', 'received']);
  assert.ok(ledgerOk());
});

test('transfer: permissions and state rules', () => {
  const t = tr.createTransfer(mgr(2), { from_branch_id: 1, items: [{ variant_id: K, qty: 1 }] });
  rejects(() => tr.approveTransfer(mgr(2), t.id), 403); // requester cannot approve its own request
  rejects(() => tr.approveTransfer(mgr(3), t.id), 404); // unrelated branch cannot even see it
  rejects(() => tr.dispatchTransfer(mgr(1), t.id), 409); // not approved yet
  tr.approveTransfer(admin, t.id);
  tr.dispatchTransfer(mgr(1), t.id);
  rejects(() => tr.receiveTransfer(mgr(1), t.id), 403); // source cannot confirm receipt
  rejects(() => tr.cancelTransfer(mgr(2), t.id), 409); // dispatched cannot be cancelled
  tr.receiveTransfer(mgr(2), t.id);
});

test('transfer: dispatch fails atomically when source lacks stock; reject and cancel', () => {
  const t = tr.createTransfer(mgr(4), { from_branch_id: 5, items: [{ variant_id: Q, qty: 3 }, { variant_id: K, qty: 1 }] });
  tr.approveTransfer(mgr(5), t.id);
  rejects(() => tr.dispatchTransfer(mgr(5), t.id), 409, /Insufficient/);
  assert.equal(tr.getTransfer(admin, t.id).status, 'approved');
  assert.equal(db.get('SELECT COUNT(*) c FROM inventory_transactions WHERE transfer_id=?', t.id).c, 0);
  tr.cancelTransfer(mgr(4), t.id);
  const t2 = tr.createTransfer(mgr(4), { from_branch_id: 5, items: [{ variant_id: Q, qty: 1 }] });
  rejects(() => tr.rejectTransfer(mgr(5), t2.id, ''), 400);
  tr.rejectTransfer(mgr(5), t2.id, 'Not available');
  rejects(() => tr.approveTransfer(mgr(5), t2.id), 409);
  rejects(() => tr.createTransfer(mgr(4), { from_branch_id: 4, items: [{ variant_id: Q, qty: 1 }] }), 400);
});

test('report reconciles: opening + movements = closing, for the business and each branch', () => {
  const today = localDay();
  for (const range of [{ from: today, to: today }, { from: addDays(today, -3), to: today }]) {
    const r = rep.buildReport({ ...range });
    for (const row of [r.totals, ...r.branches]) {
      const calc = row.opening + row.received + row.returned + row.transfer_in + row.corrections - row.sold - row.other_out - row.transfer_out - row.damaged;
      assert.equal(calc, row.closing);
    }
    assert.equal(r.totals.closing, db.get('SELECT SUM(qty) q FROM branch_inventory').q); // range ends today
  }
  const b1 = rep.buildReport({ from: localDay(), to: localDay(), branchId: 1 });
  assert.equal(b1.branches.length, 1);
  assert.ok(b1.totals.sales_value > 0 && b1.totals.purchase_value > 0);
  assert.equal(rep.resolveRange({ preset: 'last7' }).from, addDays(localDay(), -6));
  assert.throws(() => rep.resolveRange({ from: '2025-02-02', to: '2025-01-01' }), (e) => e.status === 400);
});

test('daily snapshot is generated once and stored', () => {
  const day = localDay();
  rep.generateDailyReports(day);
  rep.generateDailyReports(day);
  assert.equal(db.get('SELECT COUNT(*) c FROM daily_reports WHERE report_day=?', day).c, 6);
  assert.equal(db.get("SELECT COUNT(*) c FROM notifications WHERE type='daily_report' AND audience='admin'").c, 1);
});

test('ledger equals on-hand stock after all of the above', () => assert.ok(ledgerOk()));

test('cancel rules: sending manager, receiving unit and admin may cancel before dispatch; nobody after; outsiders never', () => {
  stockIn(mgr(1), 1, { qty: 5, variant_id: K });
  const mk = () => tr.createTransfer(mgr(1), { mode: 'send', to_branch_id: 2, items: [{ variant_id: K, qty: 1 }] });
  const a = mk(); tr.cancelTransfer(mgr(1), a.id);                                  // sender cancels own send
  const b = mk(); tr.cancelTransfer(mgr(2), b.id);                                  // receiver declines
  const c = mk(); tr.cancelTransfer(admin, c.id);                                   // admin
  const d = mk(); rejects(() => tr.cancelTransfer(mgr(3), d.id), 404);              // outsider cannot even see it
  tr.dispatchTransfer(mgr(1), d.id);
  rejects(() => tr.cancelTransfer(mgr(1), d.id), 409); rejects(() => tr.cancelTransfer(mgr(2), d.id), 409);
  tr.receiveTransfer(mgr(2), d.id);
  assert.equal(tr.getTransfer(admin, a.id).status, 'cancelled');
  assert.ok(ledgerOk());
});
