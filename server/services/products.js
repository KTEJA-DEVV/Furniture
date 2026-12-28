import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { get, all, run, tx } from '../db.js';
import { HttpError, v, nowISO, logActivity, CATEGORIES } from './common.js';

function variantInput(b, i = 0) {
  const n = `Variant ${i + 1}`;
  const out = {
    sku: v.str(b.sku, `${n} SKU`, { max: 40 }).toUpperCase(),
    variant_name: v.str(b.variant_name, `${n} name`, { max: 80 }),
    size: v.str(b.size, `${n} size`, { required: false, max: 80 }),
    color: v.str(b.color, `${n} color`, { required: false, max: 60 }),
    material: v.str(b.material, `${n} material`, { required: false, max: 80 }),
    purchase_price: v.num(b.purchase_price, `${n} purchase price`),
    selling_price: v.num(b.selling_price, `${n} selling price`),
    min_stock: v.int(b.min_stock ?? 5, `${n} minimum stock`, { min: 0, max: 100000 }),
  };
  if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(out.sku)) throw new HttpError(400, `${n} SKU may only contain letters, numbers, dot, dash and underscore`);
  return out;
}

function productInput(b) {
  let supplierId = v.int(b.supplier_id, 'supplier_id', { required: false });
  if (supplierId && !get('SELECT 1 x FROM suppliers WHERE id=?', supplierId)) throw new HttpError(404, 'Supplier not found');
  const image = v.str(b.image_url, 'Image', { required: false, max: 500 });
  if (image && !/^(\/uploads\/[A-Za-z0-9._-]+|https:\/\/[^\s"'<>]+)$/.test(image)) throw new HttpError(400, 'Image must be an uploaded file or an https URL');
  return {
    name: v.str(b.name, 'Product name', { max: 150 }),
    category: v.oneOf(b.category, 'Category', CATEGORIES),
    brand: v.str(b.brand, 'Brand', { required: false, max: 80 }),
    description: v.str(b.description, 'Description', { required: false, max: 2000 }),
    image_url: image,
    supplier_id: supplierId,
  };
}

function insertVariant(productId, vr, at) {
  if (get('SELECT 1 x FROM product_variants WHERE sku=?', vr.sku)) throw new HttpError(409, `SKU ${vr.sku} already exists`);
  const id = Number(run(
    `INSERT INTO product_variants (product_id, sku, variant_name, size, color, material, purchase_price, selling_price, min_stock, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`, productId, vr.sku, vr.variant_name, vr.size, vr.color, vr.material, vr.purchase_price, vr.selling_price,
    vr.min_stock, nowISO(at), nowISO(at)).lastInsertRowid);
  // the same variant (same SKU) exists in every branch with its own stock count
  run(`INSERT INTO branch_inventory (variant_id, branch_id, qty, min_stock, updated_at) SELECT ?, id, 0, ?, ? FROM branches`, id, vr.min_stock, nowISO(at));
  return id;
}

export function createProduct(user, b, at = new Date()) {
  const p = productInput(b);
  const variants = v.arr(b.variants, 'variants', { max: 50 }).map(variantInput);
  if (new Set(variants.map((x) => x.sku)).size !== variants.length) throw new HttpError(400, 'Duplicate SKU in the variant list');
  return tx(() => {
    const id = Number(run(
      `INSERT INTO products (name, category, brand, description, image_url, supplier_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      p.name, p.category, p.brand, p.description, p.image_url, p.supplier_id, nowISO(at), nowISO(at)).lastInsertRowid);
    for (const vr of variants) insertVariant(id, vr, at);
    logActivity(user, 'product.created', { entity: 'product', entityId: id, details: { name: p.name, variants: variants.map((x) => x.sku) }, at });
    return { id };
  });
}

export function updateProduct(user, id, b) {
  const p = productInput(b);
  return tx(() => {
    if (!get('SELECT 1 x FROM products WHERE id=?', id)) throw new HttpError(404, 'Product not found');
    run(`UPDATE products SET name=?, category=?, brand=?, description=?, image_url=?, supplier_id=?, updated_at=? WHERE id=?`,
      p.name, p.category, p.brand, p.description, p.image_url, p.supplier_id, nowISO(), id);
    logActivity(user, 'product.updated', { entity: 'product', entityId: id, details: { name: p.name } });
    return { id };
  });
}

export function addVariant(user, productId, b) {
  const vr = variantInput(b);
  return tx(() => {
    if (!get('SELECT 1 x FROM products WHERE id=?', productId)) throw new HttpError(404, 'Product not found');
    const id = insertVariant(productId, vr, new Date());
    logActivity(user, 'variant.created', { entity: 'variant', entityId: vr.sku });
    return { id };
  });
}

export function updateVariant(user, id, b) {
  const vr = variantInput(b);
  return tx(() => {
    const cur = get('SELECT sku FROM product_variants WHERE id=?', id);
    if (!cur) throw new HttpError(404, 'Variant not found');
    if (cur.sku.toUpperCase() !== vr.sku && get('SELECT 1 x FROM product_variants WHERE sku=? AND id<>?', vr.sku, id)) throw new HttpError(409, `SKU ${vr.sku} already exists`);
    run(`UPDATE product_variants SET sku=?, variant_name=?, size=?, color=?, material=?, purchase_price=?, selling_price=?, min_stock=?, updated_at=? WHERE id=?`,
      vr.sku, vr.variant_name, vr.size, vr.color, vr.material, vr.purchase_price, vr.selling_price, vr.min_stock, nowISO(), id);
    logActivity(user, 'variant.updated', { entity: 'variant', entityId: vr.sku });
    return { id };
  });
}

/** "Delete" archives the product: it disappears from lists but all stock history stays intact. */
export function archiveProduct(user, id) {
  return tx(() => {
    const p = get('SELECT name, archived FROM products WHERE id=?', id);
    if (!p) throw new HttpError(404, 'Product not found');
    run('UPDATE products SET archived=1, updated_at=? WHERE id=?', nowISO(), id);
    logActivity(user, 'product.archived', { entity: 'product', entityId: id, details: { name: p.name } });
    return { id };
  });
}
export function archiveVariant(user, id) {
  return tx(() => {
    const r = get('SELECT sku FROM product_variants WHERE id=?', id);
    if (!r) throw new HttpError(404, 'Variant not found');
    run('UPDATE product_variants SET archived=1, updated_at=? WHERE id=?', nowISO(), id);
    logActivity(user, 'variant.archived', { entity: 'variant', entityId: r.sku });
    return { id };
  });
}

/** Product catalogue. branchId limits the stock figures shown (branch users only see their own branch). */
export function listProducts(branchId, f = {}) {
  const where = ['p.archived=0'];
  const args = [];
  if (f.category) { where.push('p.category=?'); args.push(f.category); }
  if (f.q) {
    const like = `%${String(f.q).replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(p.name LIKE ? ESCAPE '\\' OR p.brand LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND v.archived=0 AND (v.sku LIKE ? ESCAPE '\\' OR v.color LIKE ? ESCAPE '\\')))`);
    args.push(like, like, like, like, like);
  }
  const products = all(
    `SELECT p.*, s.name AS supplier_name FROM products p LEFT JOIN suppliers s ON s.id=p.supplier_id WHERE ${where.join(' AND ')} ORDER BY p.name`, ...args);
  const vars = all(
    `SELECT v.*, COALESCE(SUM(bi.qty),0) AS qty FROM product_variants v
       LEFT JOIN branch_inventory bi ON bi.variant_id=v.id ${branchId ? 'AND bi.branch_id=?' : ''}
      WHERE v.archived=0 GROUP BY v.id ORDER BY v.id`, ...(branchId ? [branchId] : []));
  const byProduct = new Map();
  for (const x of vars) { if (!byProduct.has(x.product_id)) byProduct.set(x.product_id, []); byProduct.get(x.product_id).push(x); }
  for (const p of products) {
    p.variants = byProduct.get(p.id) ?? [];
    p.total_qty = p.variants.reduce((a, x) => a + x.qty, 0);
  }
  return products;
}

export function getProduct(branchId, id) {
  const p = listProducts(branchId).find((x) => x.id === id);
  if (!p) throw new HttpError(404, 'Product not found');
  const stock = all(
    `SELECT bi.variant_id, bi.branch_id, b.name AS branch_name, bi.qty, bi.min_stock FROM branch_inventory bi JOIN branches b ON b.id=bi.branch_id
      WHERE bi.variant_id IN (SELECT id FROM product_variants WHERE product_id=?) ${branchId ? 'AND bi.branch_id=?' : ''} ORDER BY bi.branch_id`,
    id, ...(branchId ? [branchId] : []));
  for (const vr of p.variants) vr.branches = stock.filter((s) => s.variant_id === vr.id);
  return p;
}

// ---- suppliers ------------------------------------------------------------------------
export const listSuppliers = () => all('SELECT * FROM suppliers ORDER BY name');
export function saveSupplier(user, b, id = null) {
  const f = {
    name: v.str(b.name, 'Supplier name', { max: 120 }), contact_person: v.str(b.contact_person, 'Contact person', { required: false, max: 120 }),
    phone: v.str(b.phone, 'Phone', { required: false, max: 40 }), email: v.str(b.email, 'Email', { required: false, max: 120 }),
    address: v.str(b.address, 'Address', { required: false, max: 300 }),
  };
  return tx(() => {
    const dup = get('SELECT id FROM suppliers WHERE name=? COLLATE NOCASE', f.name);
    if (dup && dup.id !== id) throw new HttpError(409, 'A supplier with this name already exists');
    if (id) {
      if (!get('SELECT 1 x FROM suppliers WHERE id=?', id)) throw new HttpError(404, 'Supplier not found');
      run('UPDATE suppliers SET name=?, contact_person=?, phone=?, email=?, address=? WHERE id=?', f.name, f.contact_person, f.phone, f.email, f.address, id);
    } else {
      id = Number(run('INSERT INTO suppliers (name, contact_person, phone, email, address, created_at) VALUES (?,?,?,?,?,?)',
        f.name, f.contact_person, f.phone, f.email, f.address, nowISO()).lastInsertRowid);
    }
    logActivity(user, id ? 'supplier.saved' : 'supplier.created', { entity: 'supplier', entityId: id, details: { name: f.name } });
    return { id };
  });
}

// ---- image upload (stored on local disk; swap saveImage for S3/Cloudinary in production) ----
const MAGIC = [
  ['image/png', 'png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', 'jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/webp', 'webp', (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'],
];
export function saveImage(user, b64) {
  if (typeof b64 !== 'string') throw new HttpError(400, 'No image data');
  const buf = Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length) throw new HttpError(400, 'Empty image');
  if (buf.length > 3 * 1024 * 1024) throw new HttpError(413, 'Image is too large (max 3 MB)');
  const type = MAGIC.find(([, , test]) => test(buf));
  if (!type) throw new HttpError(415, 'Only PNG, JPEG or WebP images are allowed');
  fs.mkdirSync(config.uploadDir, { recursive: true });
  const name = `${crypto.randomBytes(12).toString('hex')}.${type[1]}`;
  fs.writeFileSync(path.join(config.uploadDir, name), buf);
  logActivity(user, 'image.uploaded', { entity: 'upload', entityId: name });
  return { url: `/uploads/${name}` };
}
