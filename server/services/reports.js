import { get, all, run, tx } from '../db.js';
import { HttpError, v, nowISO, localDay, addDays, isDay, notify, logActivity, allBranches } from './common.js';

export function resolveRange({ preset, from, to } = {}) {
  const today = localDay();
  switch (preset) {
    case 'today': return { from: today, to: today, preset };
    case 'yesterday': { const y = addDays(today, -1); return { from: y, to: y, preset }; }
    case 'last7': return { from: addDays(today, -6), to: today, preset };
    case 'last30': return { from: addDays(today, -29), to: today, preset };
    default: {
      if (!preset && !from && !to) return { from: today, to: today, preset: 'today' };
      v.day(from, 'from'); v.day(to, 'to');
      if (from > to) throw new HttpError(400, '"from" date must not be after "to" date');
      if (addDays(from, 366) < to) throw new HttpError(400, 'Date range is too long (max 366 days)');
      return { from, to, preset: 'custom' };
    }
  }
}

const blank = () => ({
  opening: 0, received: 0, sold: 0, transfer_in: 0, transfer_out: 0, damaged: 0, returned: 0, other_out: 0, corrections: 0, closing: 0,
  sales_value: 0, purchase_value: 0,
});

/**
 * Build a stock movement report for [from, to] (inclusive business days).
 *   closing = opening + received + returned + transfer_in + corrections - sold - other_out - transfer_out - damaged
 * opening/closing are derived from current stock and the append-only transaction ledger, so they always reconcile.
 */
export async function buildReport({ from, to, branchId = null }) {
  const branches = (await allBranches()).filter((b) => !branchId || b.id === branchId);
  const per = new Map(branches.map((b) => [b.id, { branch_id: b.id, branch_name: b.name, ...blank(), low_stock: 0, out_of_stock: 0, in_transit_in: 0 }]));
  const filt = branchId ? 'AND branch_id = ?' : '';
  const fa = branchId ? [branchId] : [];

  const cur = await all(`SELECT branch_id, SUM(qty) q FROM branch_inventory WHERE 1=1 ${filt} GROUP BY branch_id`, ...fa);
  const fromOn = await all(`SELECT branch_id, SUM(qty_change) c FROM inventory_transactions WHERE day >= ? ${filt} GROUP BY branch_id`, from, ...fa);
  const afterTo = await all(`SELECT branch_id, SUM(qty_change) c FROM inventory_transactions WHERE day > ? ${filt} GROUP BY branch_id`, to, ...fa);
  const curMap = new Map(cur.map((r) => [r.branch_id, r.q]));
  const fromMap = new Map(fromOn.map((r) => [r.branch_id, r.c]));
  const afterMap = new Map(afterTo.map((r) => [r.branch_id, r.c]));
  for (const [id, r] of per) {
    const q = curMap.get(id) ?? 0;
    r.opening = q - (fromMap.get(id) ?? 0);
    r.closing = q - (afterMap.get(id) ?? 0);
  }

  const agg = await all(
    `SELECT branch_id, type, SUM(qty_change) net, SUM(ABS(qty_change)) abs_qty, SUM(ABS(qty_change) * COALESCE(unit_price,0)) val
       FROM inventory_transactions WHERE day BETWEEN ? AND ? ${filt} GROUP BY branch_id, type`, from, to, ...fa);
  for (const a of agg) {
    const r = per.get(a.branch_id);
    if (!r) continue;
    switch (a.type) {
      case 'STOCK_IN': r.received += a.abs_qty; r.purchase_value += a.val; break;
      case 'SALE': r.sold += a.abs_qty; r.sales_value += a.val; break;
      case 'REMOVAL': r.other_out += a.abs_qty; break;
      case 'TRANSFER_IN': r.transfer_in += a.abs_qty; break;
      case 'TRANSFER_OUT': r.transfer_out += a.abs_qty; break;
      case 'DAMAGED': case 'MISSING': r.damaged += a.abs_qty; break;
      case 'RETURN': r.returned += a.abs_qty; break;
      case 'CORRECTION': r.corrections += a.net; break;
      default: break;
    }
  }

  const stockRows = await all(
    `SELECT bi.branch_id, b.name AS branch_name, p.name AS product_name, p.category, v.sku, v.variant_name, bi.qty, bi.min_stock
       FROM branch_inventory bi JOIN product_variants v ON v.id=bi.variant_id JOIN products p ON p.id=v.product_id JOIN branches b ON b.id=bi.branch_id
      WHERE p.archived=0 AND v.archived=0 AND bi.qty <= bi.min_stock ${branchId ? 'AND bi.branch_id=?' : ''} ORDER BY bi.qty, p.name`, ...fa);
  const low_stock = [];
  const out_of_stock = [];
  for (const s of stockRows) {
    const r = per.get(s.branch_id);
    if (!r) continue;
    if (s.qty === 0) { out_of_stock.push(s); r.out_of_stock++; } else { low_stock.push(s); r.low_stock++; }
  }

  const rows = [...per.values()].map((r) => ({ ...r, sales_value: round(r.sales_value), purchase_value: round(r.purchase_value) }));
  const totals = blank();
  for (const r of rows) for (const k of Object.keys(totals)) totals[k] += r[k];
  totals.sales_value = round(totals.sales_value);
  totals.purchase_value = round(totals.purchase_value);

  const inTransit = (await get(
    `SELECT COALESCE(SUM(i.qty),0) q FROM stock_transfers t JOIN stock_transfer_items i ON i.transfer_id=t.id
      WHERE t.status='dispatched' ${branchId ? 'AND (t.from_branch_id=? OR t.to_branch_id=?)' : ''}`, ...(branchId ? [branchId, branchId] : []))).q;

  const daily = (await all(
    `SELECT day,
        SUM(CASE WHEN type='STOCK_IN' THEN qty_change ELSE 0 END) received,
        SUM(CASE WHEN type='SALE' THEN -qty_change ELSE 0 END) sold,
        SUM(CASE WHEN type='TRANSFER_IN' THEN qty_change ELSE 0 END) transfer_in,
        SUM(CASE WHEN type='TRANSFER_OUT' THEN -qty_change ELSE 0 END) transfer_out,
        SUM(CASE WHEN type IN ('DAMAGED','MISSING') THEN -qty_change ELSE 0 END) damaged,
        SUM(CASE WHEN type='RETURN' THEN qty_change ELSE 0 END) returned,
        SUM(CASE WHEN type='SALE' THEN -qty_change * COALESCE(unit_price,0) ELSE 0 END) sales_value
       FROM inventory_transactions WHERE day BETWEEN ? AND ? ${filt} GROUP BY day ORDER BY day`, from, to, ...fa))
    .map((d) => ({ ...d, sales_value: round(d.sales_value) }));

  return { from, to, branch_id: branchId, scope: branchId ? rows[0]?.branch_name ?? 'Branch' : 'All branches', generated_at: nowISO(),
    totals, in_transit: inTransit, branches: rows, daily, low_stock, out_of_stock };
}

const round = (n) => Math.round(n * 100) / 100;

// ---- Automatic end-of-day snapshots ------------------------------------------------
export async function generateDailyReports(day, user = null) {
  return await tx(async () => {
    const existed = await snapshotExists(day);
    const ids = [0, ...(await allBranches()).map((b) => b.id)];
    let created = 0;
    for (const id of ids) {
      const data = await buildReport({ from: day, to: day, branchId: id || null });
      const res = await run(
        `INSERT INTO daily_reports (report_day, branch_id, data, generated_at) VALUES (?,?,?,?)
         ON CONFLICT(report_day, branch_id) DO UPDATE SET data=excluded.data, generated_at=excluded.generated_at`, day, id, JSON.stringify(data), nowISO());
      created += res.changes;
    }
    await logActivity(user, 'report.generated', { entity: 'daily_report', entityId: day, details: { manual: !!user } });
    if (existed) return { day, created, regenerated: true };
    await notify({ type: 'daily_report', title: `Daily report ready for ${day}`, body: 'Business-wide and branch reports were generated.', link: `#/reports?from=${day}&to=${day}`,
      branchId: null, branch: false, dedupeKey: `daily_report:${day}` });
    for (const b of await allBranches()) {
      await notify({ type: 'daily_report', title: `Daily report ready for ${day}`, link: `#/reports?from=${day}&to=${day}`, branchId: b.id, admin: false,
        dedupeKey: `daily_report:${day}` });
    }
    return { day, created };
  });
}

export const listSnapshots = async (branchId, limit = 60) =>
  await all(`SELECT report_day, branch_id, generated_at FROM daily_reports WHERE branch_id=? ORDER BY report_day DESC LIMIT ?`, branchId || 0, limit);

export async function hasTransactions(day) {
  return !!await get('SELECT 1 x FROM inventory_transactions WHERE day=? LIMIT 1', day);
}
export const snapshotExists = async (day) => !!await get('SELECT 1 x FROM daily_reports WHERE report_day=? AND branch_id=0', day);
export { isDay };
