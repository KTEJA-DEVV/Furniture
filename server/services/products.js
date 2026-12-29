import crypto from 'node:crypto';
import { get, all, run, insert, tx } from '../db.js';
import { HttpError, v, nowISO, logActivity, CATEGORIES, searchClause } from './common.js';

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

async function productInput(b) {
  let supplierId = v.int(b.supplier_id, 'supplier_id', { required: false });
  if (supplierId && !await get('SELECT 1 x FROM suppliers WHERE id=?', supplierId)) throw new HttpError(404, 'Supplier not found');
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

async function insertVariant(productId, vr, at) {
  if (await get('SELECT 1 x FROM product_variants WHERE sku=?', vr.sku)) throw new HttpError(409, `SKU ${vr.sku} already exists`);
  const id = (await insert(
    `INSERT INTO product_variants (product_id, sku, variant_name, size, color, material, purchase_price, selling_price, min_stock, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`, productId, vr.sku, vr.variant_name, vr.size, vr.color, vr.material, vr.purchase_price, vr.selling_price,
    vr.min_stock, nowISO(at), nowISO(at)));
  // the same variant (same SKU) exists in every branch with its own stock count
  await run(`INSERT INTO branch_inventory (variant_id, branch_id, qty, min_stock, updated_at) SELECT CAST(? AS INTEGER), id, 0, CAST(? AS INTEGER), CAST(? AS TEXT) FROM branches`, id, vr.min_stock, nowISO(at));
  return id;
}

export async function createProduct(user, b, at = new Date()) {
  const p = await productInput(b);
  const variants = v.arr(b.variants, 'variants', { max: 50 }).map(variantInput);
  if (new Set(variants.map((x) => x.sku)).size !== variants.length) throw new HttpError(400, 'Duplicate SKU in the variant list');
  return await tx(async () => {
    const id = (await insert(
      `INSERT INTO products (name, category, brand, description, image_url, supplier_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      p.name, p.category, p.brand, p.description, p.image_url, p.supplier_id, nowISO(at), nowISO(at)));
    for (const vr of variants) await insertVariant(id, vr, at);
    await logActivity(user, 'product.created', { entity: 'product', entityId: id, details: { name: p.name, variants: variants.map((x) => x.sku) }, at });
    return { id };
  });
}

export async function updateProduct(user, id, b) {
  const p = await productInput(b);
  return await tx(async () => {
    if (!await get('SELECT 1 x FROM products WHERE id=?', id)) throw new HttpError(404, 'Product not found');
    await run(`UPDATE products SET name=?, category=?, brand=?, description=?, image_url=?, supplier_id=?, updated_at=? WHERE id=?`,
      p.name, p.category, p.brand, p.description, p.image_url, p.supplier_id, nowISO(), id);
    await logActivity(user, 'product.updated', { entity: 'product', entityId: id, details: { name: p.name } });
    return { id };
  });
}

export async function addVariant(user, productId, b) {
  const vr = variantInput(b);
  return await tx(async () => {
    if (!await get('SELECT 1 x FROM products WHERE id=?', productId)) throw new HttpError(404, 'Product not found');
    const id = await insertVariant(productId, vr, new Date());
    await logActivity(user, 'variant.created', { entity: 'variant', entityId: vr.sku });
    return { id };
  });
}

export async function updateVariant(user, id, b) {
  const vr = variantInput(b);
  return await tx(async () => {
    const cur = await get('SELECT sku FROM product_variants WHERE id=?', id);
    if (!cur) throw new HttpError(404, 'Variant not found');
    if (cur.sku.toUpperCase() !== vr.sku && await get('SELECT 1 x FROM product_variants WHERE sku=? AND id<>?', vr.sku, id)) throw new HttpError(409, `SKU ${vr.sku} already exists`);
    await run(`UPDATE product_variants SET sku=?, variant_name=?, size=?, color=?, material=?, purchase_price=?, selling_price=?, min_stock=?, updated_at=? WHERE id=?`,
      vr.sku, vr.variant_name, vr.size, vr.color, vr.material, vr.purchase_price, vr.selling_price, vr.min_stock, nowISO(), id);
    await logActivity(user, 'variant.updated', { entity: 'variant', entityId: vr.sku });
    return { id };
  });
}

/** "Delete" archives the product: it disappears from lists but all stock history stays intact. */
export async function archiveProduct(user, id) {
  return await tx(async () => {
    const p = await get('SELECT name, archived FROM products WHERE id=?', id);
    if (!p) throw new HttpError(404, 'Product not found');
    await run('UPDATE products SET archived=1, updated_at=? WHERE id=?', nowISO(), id);
    await logActivity(user, 'product.archived', { entity: 'product', entityId: id, details: { name: p.name } });
    return { id };
  });
}
export async function archiveVariant(user, id) {
  return await tx(async () => {
    const r = await get('SELECT sku FROM product_variants WHERE id=?', id);
    if (!r) throw new HttpError(404, 'Variant not found');
    await run('UPDATE product_variants SET archived=1, updated_at=? WHERE id=?', nowISO(), id);
    await logActivity(user, 'variant.archived', { entity: 'variant', entityId: r.sku });
    return { id };
  });
}

/** Product catalogue. branchId limits the stock figures shown (branch users only see their own branch). */
export async function listProducts(branchId, f = {}) {
  const where = ['p.archived=0'];
  const args = [];
  if (f.category) { where.push('p.category=?'); args.push(f.category); }
  if (f.q) {
    const c1 = searchClause(['p.name', 'p.brand', 'p.category'], f.q);
    const c2 = searchClause(['v.sku', 'v.color'], f.q);
    where.push(`(${c1.sql} OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND v.archived=0 AND ${c2.sql}))`);
    args.push(...c1.args, ...c2.args);
  }
  const products = await all(
    `SELECT p.*, s.name AS supplier_name FROM products p LEFT JOIN suppliers s ON s.id=p.supplier_id WHERE ${where.join(' AND ')} ORDER BY p.name`, ...args);
  const vars = await all(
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

export async function getProduct(branchId, id) {
  const p = (await listProducts(branchId)).find((x) => x.id === id);
  if (!p) throw new HttpError(404, 'Product not found');
  const stock = await all(
    `SELECT bi.variant_id, bi.branch_id, b.name AS branch_name, bi.qty, bi.min_stock FROM branch_inventory bi JOIN branches b ON b.id=bi.branch_id
      WHERE bi.variant_id IN (SELECT id FROM product_variants WHERE product_id=?) ${branchId ? 'AND bi.branch_id=?' : ''} ORDER BY bi.branch_id`,
    id, ...(branchId ? [branchId] : []));
  for (const vr of p.variants) vr.branches = stock.filter((s) => s.variant_id === vr.id);
  return p;
}

// ---- suppliers ------------------------------------------------------------------------
export const listSuppliers = async () => await all('SELECT * FROM suppliers ORDER BY name');
export async function saveSupplier(user, b, id = null) {
  const f = {
    name: v.str(b.name, 'Supplier name', { max: 120 }), contact_person: v.str(b.contact_person, 'Contact person', { required: false, max: 120 }),
    phone: v.str(b.phone, 'Phone', { required: false, max: 40 }), email: v.str(b.email, 'Email', { required: false, max: 120 }),
    address: v.str(b.address, 'Address', { required: false, max: 300 }),
  };
  return await tx(async () => {
    const dup = await get('SELECT id FROM suppliers WHERE LOWER(name)=LOWER(?)', f.name);
    if (dup && dup.id !== id) throw new HttpError(409, 'A supplier with this name already exists');
    if (id) {
      if (!await get('SELECT 1 x FROM suppliers WHERE id=?', id)) throw new HttpError(404, 'Supplier not found');
      await run('UPDATE suppliers SET name=?, contact_person=?, phone=?, email=?, address=? WHERE id=?', f.name, f.contact_person, f.phone, f.email, f.address, id);
    } else {
      id = (await insert('INSERT INTO suppliers (name, contact_person, phone, email, address, created_at) VALUES (?,?,?,?,?,?)',
        f.name, f.contact_person, f.phone, f.email, f.address, nowISO()));
    }
    await logActivity(user, id ? 'supplier.saved' : 'supplier.created', { entity: 'supplier', entityId: id, details: { name: f.name } });
    return { id };
  });
}

// ---- image upload (stored on local disk; swap saveImage for S3/Cloudinary in production) ----
const MAGIC = [
  ['image/png', 'png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', 'jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/webp', 'webp', (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'],
];
export async function saveImage(user, b64) {
  if (typeof b64 !== 'string') throw new HttpError(400, 'No image data');
  const buf = Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length) throw new HttpError(400, 'Empty image');
  if (buf.length > 3 * 1024 * 1024) throw new HttpError(413, 'Image is too large (max 3 MB)');
  const type = MAGIC.find(([, , test]) => test(buf));
  if (!type) throw new HttpError(415, 'Only PNG, JPEG or WebP images are allowed');
  const name = `${crypto.randomBytes(12).toString('hex')}.${type[1]}`;
  // Stored in the database (no local disk on serverless hosts) and served from /uploads/<name>
  await run('INSERT INTO uploads (name, type, data, created_at) VALUES (?,?,?,?)', name, type[0], buf, nowISO());
  await logActivity(user, 'image.uploaded', { entity: 'upload', entityId: name });
  return { url: `/uploads/${name}` };
}

export async function getUpload(name) {
  const row = await get('SELECT type, data FROM uploads WHERE name=?', name);
  return row ? { type: row.type, data: Buffer.from(row.data) } : null;
}
