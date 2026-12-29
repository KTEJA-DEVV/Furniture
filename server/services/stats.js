import { get, all } from '../db.js';
import { localDay, addDays } from './common.js';
import { listInventory } from './inventory.js';

/** Dashboard data for one branch (branchId) or the whole business (null). */
export async function dashboard(branchId) {
  const bf = branchId ? 'AND bi.branch_id = ?' : '';
  const a = branchId ? [branchId] : [];
  const live = `FROM branch_inventory bi JOIN product_variants v ON v.id=bi.variant_id JOIN products p ON p.id=v.product_id
                JOIN branches b ON b.id=bi.branch_id WHERE p.archived=0 AND v.archived=0 AND b.active=1 ${bf}`;

  const k = await get(
    `SELECT COUNT(DISTINCT p.id) AS products, COUNT(DISTINCT v.id) AS variants, COALESCE(SUM(bi.qty),0) AS qty,
            COALESCE(SUM(bi.qty * v.purchase_price),0) AS cost_value, COALESCE(SUM(bi.qty * v.selling_price),0) AS retail_value,
            COALESCE(SUM(CASE WHEN bi.qty > 0 AND bi.qty <= bi.min_stock THEN 1 ELSE 0 END),0) AS low_n, COALESCE(SUM(CASE WHEN bi.qty = 0 THEN 1 ELSE 0 END),0) AS out_n ${live}`, ...a);
  const reserved = (await get(
    `SELECT COALESCE(SUM(i.qty),0) AS q FROM stock_transfers t JOIN stock_transfer_items i ON i.transfer_id=t.id
      WHERE t.status='approved' ${branchId ? 'AND t.from_branch_id=?' : ''}`, ...a)).q;
  const transit = (await get(
    `SELECT COALESCE(SUM(i.qty),0) AS q FROM stock_transfers t JOIN stock_transfer_items i ON i.transfer_id=t.id
      WHERE t.status='dispatched' ${branchId ? 'AND (t.from_branch_id=? OR t.to_branch_id=?)' : ''}`, ...(branchId ? [branchId, branchId] : []))).q;
  const today = localDay();
  const mv = await get(
    `SELECT COALESCE(SUM(CASE WHEN type IN ('STOCK_IN','RETURN','TRANSFER_IN') THEN qty_change ELSE 0 END),0) AS stock_in,
            COALESCE(SUM(CASE WHEN type IN ('SALE','REMOVAL','TRANSFER_OUT','DAMAGED','MISSING') THEN -qty_change ELSE 0 END),0) AS stock_out
       FROM inventory_transactions WHERE day=? ${branchId ? 'AND branch_id=?' : ''}`, today, ...a);

  const kpis = {
    total_products: k.products, total_variants: k.variants, total_qty: k.qty, inventory_value: k.cost_value, retail_value: k.retail_value,
    available_stock: k.qty - reserved, reserved, in_transit: transit, low_stock: k.low_n, out_of_stock: k.out_n,
    branches: branchId ? 1 : (await get('SELECT COUNT(*) AS c FROM branches WHERE active=1')).c,
    today_in: mv.stock_in, today_out: mv.stock_out,
  };

  const byBranch = branchId ? [] : await all(
    `SELECT b.id, b.name, SUM(bi.qty) AS qty, SUM(bi.qty*v.purchase_price) AS value ${live} GROUP BY b.id ORDER BY b.id`);
  const byCategory = await all(`SELECT p.category AS name, SUM(bi.qty) AS qty, SUM(bi.qty*v.purchase_price) AS value ${live} GROUP BY p.category ORDER BY SUM(bi.qty) DESC`, ...a);
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
  const mvDays = await all(
    `SELECT day, SUM(CASE WHEN type IN ('STOCK_IN','RETURN','TRANSFER_IN') THEN qty_change ELSE 0 END) stock_in,
            SUM(CASE WHEN type IN ('SALE','REMOVAL','TRANSFER_OUT','DAMAGED','MISSING') THEN -qty_change ELSE 0 END) stock_out
       FROM inventory_transactions WHERE day >= ? ${branchId ? 'AND branch_id=?' : ''} GROUP BY day`, days[0], ...a);
  const dm = new Map(mvDays.map((d) => [d.day, d]));
  const daily = days.map((d) => ({ day: d, stock_in: dm.get(d)?.stock_in ?? 0, stock_out: dm.get(d)?.stock_out ?? 0 }));
  const top = await all(`SELECT p.id, p.name, p.category, SUM(bi.qty) qty ${live} GROUP BY p.id ORDER BY SUM(bi.qty) DESC, p.name LIMIT 10`, ...a);
  const lowList = await all(
    `SELECT p.name product_name, v.sku, v.variant_name, b.name branch_name, bi.branch_id, bi.qty, bi.min_stock ${live} AND bi.qty <= bi.min_stock
      ORDER BY bi.qty ASC, (bi.qty * 1.0 / CASE WHEN bi.min_stock > 1 THEN bi.min_stock ELSE 1 END) ASC, p.name LIMIT 10`, ...a);
  const recent = await all(
    `SELECT t.id, t.created_at, t.type, t.qty_change, t.new_qty, v.sku, p.name product_name, v.variant_name, b.name branch_name, u.name user_name
       FROM inventory_transactions t JOIN product_variants v ON v.id=t.variant_id JOIN products p ON p.id=v.product_id
       JOIN branches b ON b.id=t.branch_id LEFT JOIN users u ON u.id=t.user_id ${branchId ? 'WHERE t.branch_id=?' : ''}
      ORDER BY t.id DESC LIMIT 10`, ...a);
  return { kpis, byBranch, byCategory, daily, top, lowList, recent, scope: branchId ?? 'all' };
}

/** Business analytics for the admin: sales trend, margin, best/slow movers, branch performance. */
export async function analytics({ from, to }) {
  const base = `FROM sales s JOIN sale_items si ON si.sale_id=s.id JOIN product_variants v ON v.id=si.variant_id
                JOIN products p ON p.id=v.product_id JOIN branches b ON b.id=s.branch_id WHERE s.day BETWEEN ? AND ?`;
  const m = `SUM(si.qty) AS units, SUM(si.qty*si.unit_price) AS revenue, SUM(si.qty*(si.unit_price - v.purchase_price)) AS margin`;
  const trend = await all(`SELECT s.day, b.id branch_id, b.name branch_name, ${m} ${base} GROUP BY s.day, b.id ORDER BY s.day`, from, to);
  const byBranch = await all(
    `SELECT b.id, b.name, COALESCE(x.units,0) units, COALESCE(x.revenue,0) revenue, COALESCE(x.margin,0) margin, COALESCE(x.orders,0) orders,
            COALESCE(st.value,0) stock_value, COALESCE(st.qty,0) stock_qty
       FROM branches b
       LEFT JOIN (SELECT s.branch_id, ${m}, COUNT(DISTINCT s.id) AS orders ${base} GROUP BY s.branch_id) x ON x.branch_id=b.id
       LEFT JOIN (SELECT bi.branch_id, SUM(bi.qty) AS qty, SUM(bi.qty*v.purchase_price) AS value FROM branch_inventory bi JOIN product_variants v ON v.id=bi.variant_id GROUP BY bi.branch_id) st ON st.branch_id=b.id
      WHERE b.active=1 ORDER BY b.id`, from, to);
  const byCategory = await all(`SELECT p.category AS name, ${m} ${base} GROUP BY p.category ORDER BY SUM(si.qty*si.unit_price) DESC`, from, to);
  const topProducts = await all(`SELECT p.name, p.category, ${m} ${base} GROUP BY p.id ORDER BY SUM(si.qty) DESC LIMIT 10`, from, to);
  const slow = await all(
    `SELECT p.name, v.sku, v.variant_name, SUM(bi.qty) AS qty, SUM(bi.qty*v.purchase_price) AS value
       FROM product_variants v JOIN products p ON p.id=v.product_id JOIN branch_inventory bi ON bi.variant_id=v.id
      WHERE p.archived=0 AND v.archived=0 AND v.id NOT IN (SELECT si.variant_id FROM sales s JOIN sale_items si ON si.sale_id=s.id WHERE s.day BETWEEN ? AND ?)
      GROUP BY v.id, p.id HAVING SUM(bi.qty) > 0 ORDER BY SUM(bi.qty*v.purchase_price) DESC LIMIT 10`, from, to);
  const totals = await get(`SELECT COALESCE(SUM(si.qty),0) AS units, COALESCE(SUM(si.qty*si.unit_price),0) AS revenue,
      COALESCE(SUM(si.qty*(si.unit_price - v.purchase_price)),0) AS margin, COUNT(DISTINCT s.id) AS orders ${base}`, from, to);
  return { from, to, totals, trend, byBranch, byCategory, topProducts, slow };
}

/** Global search across products, SKUs, categories, brands, branches and stock availability keywords. */
export async function globalSearch(user, q, branchId) {
  const term = String(q || '').trim();
  if (!term) return { items: [], branches: [] };
  const f = { q: term, branch_id: branchId };
  const kw = term.toLowerCase();
  if (/^(out of stock|out|sold out)$/.test(kw)) { delete f.q; f.status = 'out'; }
  else if (/^(low|low stock)$/.test(kw)) { delete f.q; f.status = 'low'; }
  else if (/^(in stock|available)$/.test(kw)) { delete f.q; f.status = 'available'; }
  const items = await listInventory(user, f, { limit: 12 });
  const branches = branchId ? [] : await all(`SELECT id, name FROM branches WHERE active=1 AND (LOWER(name) LIKE ? OR LOWER(code) LIKE ?) LIMIT 5`, `%${term.toLowerCase()}%`, `%${term.toLowerCase()}%`);
  return { items, branches };
}
