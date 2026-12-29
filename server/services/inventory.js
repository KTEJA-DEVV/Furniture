import { get, all, run, insert, tx, lockStockRow } from '../db.js';
import { HttpError, v, nowISO, localDay, logActivity, notify, resolveBranch, branchName, isAdmin, searchClause } from './common.js';

const POSITIVE = new Set(['STOCK_IN', 'RETURN', 'TRANSFER_IN']);
export const status = (qty, min) => (qty <= 0 ? 'out' : qty <= min ? 'low' : 'in');

/**
 * The single place where stock quantity changes. Every call validates, updates branch_inventory and
 * appends an immutable inventory_transactions row inside one DB transaction.
 */
export async function applyStock({
  variantId, branchId, delta, type, user, unitPrice = null, reference = null, supplierId = null,
  reason = null, note = null, transferId = null, saleId = null, at = new Date(), silent = false,
}) {
  if (!Number.isInteger(delta) || delta === 0) throw new HttpError(400, 'Quantity must be a non-zero whole number');
  if (POSITIVE.has(type) !== delta > 0) throw new HttpError(400, `Invalid quantity direction for ${type}`);
  return await tx(async () => {
    const variant = await get(
      `SELECT v.*, p.name AS product_name, p.archived AS p_archived FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=?`, variantId);
    if (!variant) throw new HttpError(404, 'Product variant not found');
    if ((variant.archived || variant.p_archived) && !silent) throw new HttpError(409, `${variant.sku} is archived and cannot be changed`);
    await run(`INSERT INTO branch_inventory (variant_id, branch_id, qty, min_stock, updated_at) VALUES (?,?,0,?,?) ON CONFLICT DO NOTHING`,
      variantId, branchId, variant.min_stock, nowISO(at));
    // One atomic, guarded UPDATE: it takes the row lock (so concurrent requests queue up), refuses to go below zero,
    // and returns the resulting quantity, so the ledger's before/after values are always exact.
    const upd = await get('UPDATE branch_inventory SET qty = qty + ?, updated_at = ? WHERE variant_id=? AND branch_id=? AND qty + ? >= 0 RETURNING qty, min_stock',
      delta, nowISO(at), variantId, branchId, delta);
    if (!upd) {
      const cur = await get('SELECT qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', variantId, branchId);
      throw new HttpError(409, `Insufficient stock for ${variant.sku} at ${await branchName(branchId)}: ${cur.qty} available, ${-delta} requested`,
        { available: cur.qty, requested: -delta, sku: variant.sku });
    }
    const next = upd.qty;
    const prev = next - delta;
    const txId = await insert(
      `INSERT INTO inventory_transactions (variant_id, branch_id, type, qty_change, prev_qty, new_qty, unit_price, reference, supplier_id,
         reason, note, transfer_id, sale_id, user_id, day, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      variantId, branchId, type, delta, prev, next, unitPrice, reference, supplierId, reason, note, transferId, saleId,
      user?.id ?? null, localDay(at), nowISO(at));
    await logActivity(user, `stock.${type.toLowerCase()}`, {
      entity: 'variant', entityId: variant.sku, branchId, prevQty: prev, newQty: next, at,
      details: { product: variant.product_name, variant: variant.variant_name, change: delta, reference, reason },
    });
    if (!silent) await raiseAlerts({ variant, branchId, prev, next, delta, type, min: upd.min_stock, at });
    return { id: txId, prev_qty: prev, new_qty: next, sku: variant.sku };
  });
}

async function raiseAlerts({ variant, branchId, prev, next, delta, type, min, at }) {
  const bn = await branchName(branchId);
  const label = `${variant.product_name} (${variant.variant_name}) · ${variant.sku}`;
  const link = `#/inventory?q=${encodeURIComponent(variant.sku)}`;
  if (next === 0 && prev > 0) {
    await notify({ type: 'out_of_stock', title: `Out of stock at ${bn}`, body: label, link, branchId, at });
  } else if (next <= min && prev > min) {
    await notify({ type: 'low_stock', title: `Low stock at ${bn}`, body: `${label}: ${next} left (minimum ${min})`, link, branchId, at });
  }
  if (type === 'STOCK_IN') {
    await notify({ type: 'stock_received', title: `New stock received at ${bn}`, body: `${delta} × ${label}`, link, branchId, at });
  }
  if (['DAMAGED', 'MISSING', 'CORRECTION'].includes(type)) {
    const abs = Math.abs(delta);
    if (abs >= 10 || (prev > 0 && abs >= 3 && abs / prev >= 0.3)) {
      await notify({ type: 'unusual_adjustment', title: `Unusual ${type.toLowerCase()} adjustment at ${bn}`,
        body: `${delta > 0 ? '+' : ''}${delta} × ${label} (was ${prev}, now ${next})`, link, branchId, branch: false, at });
    }
  }
}

// ---- Stock in ---------------------------------------------------------------
export async function stockIn(user, b, at = new Date()) {
  const branchId = await resolveBranch(user, b.branch_id);
  const variantId = v.int(b.variant_id, 'variant_id');
  const qty = v.int(b.qty, 'Quantity', { max: 100000 });
  const price = v.num(b.purchase_price, 'Purchase price');
  const reference = v.str(b.reference, 'Invoice / reference number', { max: 60 });
  const note = v.str(b.note, 'Note', { required: false, max: 500 });
  let supplierId = v.int(b.supplier_id, 'supplier_id', { required: false });
  return await tx(async () => {
    if (!supplierId && b.supplier_name) {
      const name = v.str(b.supplier_name, 'Supplier name', { max: 120 });
      await run(`INSERT INTO suppliers (name, contact_person, phone, email, created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`,
        name, v.str(b.supplier_contact, 'Supplier contact', { required: false, max: 120 }),
        v.str(b.supplier_phone, 'Supplier phone', { required: false, max: 40 }), v.str(b.supplier_email, 'Supplier email', { required: false, max: 120 }), nowISO(at));
      supplierId = (await get('SELECT id FROM suppliers WHERE name=?', name)).id;
    }
    if (supplierId && !await get('SELECT 1 x FROM suppliers WHERE id=?', supplierId)) throw new HttpError(404, 'Supplier not found');
    if (!supplierId) throw new HttpError(400, 'Supplier details are required');
    await lockStockRow(variantId, branchId); // a concurrent entry with the same reference must wait, then see this one
    const dup = await get(`SELECT id FROM inventory_transactions WHERE type='STOCK_IN' AND branch_id=? AND variant_id=? AND LOWER(reference)=LOWER(?)`,
      branchId, variantId, reference);
    if (dup) throw new HttpError(409, `Duplicate: reference "${reference}" was already recorded for this product at this branch`);
    const r = await applyStock({ variantId, branchId, delta: qty, type: 'STOCK_IN', user, unitPrice: price, reference, supplierId, note, at });
    await run('UPDATE product_variants SET purchase_price=?, updated_at=? WHERE id=?', price, nowISO(at), variantId); // latest cost
    return r;
  });
}

// ---- Stock out (sales and other removals) -------------------------------------
export const OUT_REASONS = ['sale', 'showroom_display', 'sample_gift', 'other'];

export async function stockOut(user, b, at = new Date()) {
  const branchId = await resolveBranch(user, b.branch_id);
  const reason = v.oneOf(b.reason, 'Reason', OUT_REASONS);
  const items = v.arr(b.items, 'items', { max: 50 });
  const invoice = v.str(b.invoice_no, 'Invoice number', { required: reason === 'sale', max: 60 });
  const customer = v.str(b.customer_name, 'Customer name', { required: false, max: 120 });
  const note = v.str(b.note, 'Note', { required: reason !== 'sale', max: 500 });
  const lines = items.map((it, i) => ({
    variantId: v.int(it.variant_id, `Item ${i + 1} product`),
    qty: v.int(it.qty, `Item ${i + 1} quantity`, { max: 100000 }),
    price: it.unit_price == null || it.unit_price === '' ? null : v.num(it.unit_price, `Item ${i + 1} price`),
  }));
  if (new Set(lines.map((l) => l.variantId)).size !== lines.length) throw new HttpError(400, 'Each product may appear only once per entry');
  return await tx(async () => {
    let saleId = null;
    let total = 0;
    const done = [];
    if (reason === 'sale') {
      if (await get('SELECT 1 x FROM sales WHERE branch_id=? AND LOWER(invoice_no)=LOWER(?)', branchId, invoice)) {
        throw new HttpError(409, `Duplicate: invoice "${invoice}" was already recorded at this branch`);
      }
      saleId = (await insert(`INSERT INTO sales (branch_id, invoice_no, customer_name, total, user_id, day, created_at) VALUES (?,?,?,0,?,?,?)`,
        branchId, invoice, customer, user.id, localDay(at), nowISO(at)));
    }
    for (const l of lines) {
      const variant = await get('SELECT selling_price FROM product_variants WHERE id=?', l.variantId);
      if (!variant) throw new HttpError(404, 'Product variant not found');
      const price = l.price ?? variant.selling_price;
      const r = await applyStock({
        variantId: l.variantId, branchId, delta: -l.qty, type: reason === 'sale' ? 'SALE' : 'REMOVAL', user,
        unitPrice: price, reference: invoice, reason, note, saleId, at,
      });
      if (saleId) {
        await run('INSERT INTO sale_items (sale_id, variant_id, qty, unit_price) VALUES (?,?,?,?)', saleId, l.variantId, l.qty, price);
        total += l.qty * price;
      }
      done.push(r);
    }
    if (saleId) await run('UPDATE sales SET total=? WHERE id=?', Math.round(total * 100) / 100, saleId);
    return { sale_id: saleId, total, items: done };
  });
}

// ---- Adjustments: damaged / missing / returned / manual correction -----------------
export const ADJUST_TYPES = { damaged: 'DAMAGED', missing: 'MISSING', returned: 'RETURN', correction: 'CORRECTION' };

export async function adjustStock(user, b, at = new Date()) {
  const branchId = await resolveBranch(user, b.branch_id);
  const kind = v.oneOf(b.kind, 'Adjustment type', Object.keys(ADJUST_TYPES));
  const variantId = v.int(b.variant_id, 'variant_id');
  const reason = v.str(b.reason, 'Reason', { max: 500, min: 3 });
  return await tx(async () => {
    let delta;
    await lockStockRow(variantId, branchId);
    if (kind === 'correction') {
      const target = v.int(b.new_qty, 'Corrected quantity', { min: 0 });
      const cur = (await get('SELECT qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', variantId, branchId))?.qty ?? 0;
      delta = target - cur;
      if (delta === 0) throw new HttpError(400, 'Corrected quantity equals the current quantity');
    } else {
      const qty = v.int(b.qty, 'Quantity', { max: 100000 });
      delta = kind === 'returned' ? qty : -qty;
    }
    const ref = v.str(b.reference, 'Reference', { required: false, max: 60 });
    return await applyStock({ variantId, branchId, delta, type: ADJUST_TYPES[kind], user, reason, reference: ref, at });
  });
}

export async function updateThreshold(user, b) {
  const branchId = await resolveBranch(user, b.branch_id);
  const variantId = v.int(b.variant_id, 'variant_id');
  const min = v.int(b.min_stock, 'Minimum stock', { min: 0, max: 100000 });
  return await tx(async () => {
    const row = await get('SELECT min_stock, qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', variantId, branchId);
    if (!row) throw new HttpError(404, 'Inventory record not found');
    await run('UPDATE branch_inventory SET min_stock=? WHERE variant_id=? AND branch_id=?', min, variantId, branchId);
    await logActivity(user, 'inventory.threshold', { entity: 'variant', entityId: variantId, branchId, details: { from: row.min_stock, to: min } });
    return { min_stock: min };
  });
}

// ---- Queries -------------------------------------------------------------------
const SORTS = {
  product: 'p.name', sku: 'v.sku', category: 'p.category', brand: 'p.brand', branch: 'b.name', qty: 'bi.qty',
  value: 'bi.qty * v.purchase_price', updated: 'bi.updated_at', price: 'v.selling_price',
};

/** Inventory rows (variant × branch) with search, status and recency filters. */
export async function listInventory(user, f = {}, { limit = 5000 } = {}) {
  const where = ['p.archived = 0', 'v.archived = 0', 'b.active = 1'];
  const args = [];
  const branchId = f.branch_id;
  if (branchId) { where.push('bi.branch_id = ?'); args.push(branchId); }
  if (f.category) { where.push('p.category = ?'); args.push(f.category); }
  if (f.product_id) { where.push('p.id = ?'); args.push(Number(f.product_id)); }
  if (f.variant_id) { where.push('v.id = ?'); args.push(Number(f.variant_id)); }
  if (f.q) {
    const c = searchClause(['p.name', 'v.sku', 'p.category', 'p.brand', 'b.name', 'v.variant_name', 'v.color', 'v.material'], f.q);
    where.push(c.sql); args.push(...c.args);
  }
  if (f.status === 'in') where.push('bi.qty > bi.min_stock');
  else if (f.status === 'low') where.push('bi.qty > 0 AND bi.qty <= bi.min_stock');
  else if (f.status === 'out') where.push('bi.qty = 0');
  else if (f.status === 'available') where.push('bi.qty > 0');
  if (f.recent) { where.push('bi.updated_at >= ?'); args.push(nowISO(new Date(Date.now() - Number(f.recent) * 86400000))); }
  const order = `${SORTS[f.sort] || 'p.name'} ${f.dir === 'desc' ? 'DESC' : 'ASC'}, v.sku, b.id`;
  const rows = await all(
    `SELECT v.id AS variant_id, p.id AS product_id, p.name AS product_name, p.category, p.brand, p.image_url, v.sku, v.variant_name,
            v.size, v.color, v.material, v.purchase_price, v.selling_price, bi.branch_id, b.name AS branch_name,
            bi.qty, bi.min_stock, bi.updated_at, s.name AS supplier_name, p.created_at
       FROM branch_inventory bi
       JOIN product_variants v ON v.id = bi.variant_id
       JOIN products p ON p.id = v.product_id
       JOIN branches b ON b.id = bi.branch_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${Number(limit)}`, ...args);
  for (const r of rows) {
    r.status = status(r.qty, r.min_stock);
    r.value = r.qty * r.purchase_price;
  }
  return rows;
}

export async function listTransactions(user, f = {}) {
  const where = ['1=1'];
  const args = [];
  if (f.branch_id) { where.push('t.branch_id=?'); args.push(f.branch_id); }
  if (f.type) { where.push('t.type=?'); args.push(f.type); }
  if (f.variant_id) { where.push('t.variant_id=?'); args.push(Number(f.variant_id)); }
  if (f.from) { where.push('t.day>=?'); args.push(f.from); }
  if (f.to) { where.push('t.day<=?'); args.push(f.to); }
  if (f.q) {
    const c = searchClause(['v.sku', 'p.name', 't.reference'], f.q);
    where.push(c.sql); args.push(...c.args);
  }
  return await all(
    `SELECT t.id, t.created_at, t.day, t.type, t.qty_change, t.prev_qty, t.new_qty, t.unit_price, t.reference, t.reason, t.note,
            v.sku, v.variant_name, p.name AS product_name, b.name AS branch_name, t.branch_id, u.name AS user_name, s.name AS supplier_name
       FROM inventory_transactions t
       JOIN product_variants v ON v.id=t.variant_id JOIN products p ON p.id=v.product_id
       JOIN branches b ON b.id=t.branch_id LEFT JOIN users u ON u.id=t.user_id LEFT JOIN suppliers s ON s.id=t.supplier_id
      WHERE ${where.join(' AND ')} ORDER BY t.id DESC LIMIT ${Math.min(Number(f.limit) || 500, 5000)}`, ...args);
}

/** Wraps a mutation so retries with the same request id return the original result instead of repeating it. */
export async function withIdempotency(user, key, fn) {
  if (!key) return fn();
  if (typeof key !== 'string' || key.length > 80) throw new HttpError(400, 'Invalid request_id');
  return await tx(async () => {
    const hit = await get('SELECT response FROM idempotency_keys WHERE key=? AND user_id=?', key, user.id);
    if (hit) return { ...JSON.parse(hit.response), replayed: true };
    const out = await fn();
    await run('INSERT INTO idempotency_keys (key, user_id, response, created_at) VALUES (?,?,?,?)', key, user.id, JSON.stringify(out), nowISO());
    return out;
  });
}

export { isAdmin };
