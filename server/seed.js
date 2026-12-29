/*
 * Usage:
 *   node server/seed.js --reset                      wipe the database file and load 30 days of demo data
 *   node server/seed.js --bootstrap EMAIL PASSWORD   production: create the 5 branches + one admin, no demo data
 */
import fs from 'node:fs';
import { config } from './config.js';

const args = process.argv.slice(2);
const reset = args.includes('--reset');
const bootstrap = args.includes('--bootstrap');
if (!reset && !bootstrap) {
  console.error('Specify --reset (demo data) or --bootstrap EMAIL PASSWORD (empty production setup).');
  process.exit(1);
}
if (reset && !config.databaseUrl && config.dbPath !== ':memory:') for (const suffix of ['', '-wal', '-shm']) fs.rmSync(config.dbPath + suffix, { force: true });
if (reset && config.databaseUrl) {
  if (process.env.CONFIRM_RESET !== 'yes') {
    console.error('Refusing to wipe a PostgreSQL database. Re-run with CONFIRM_RESET=yes if you really want to replace ALL data with demo data.');
    process.exit(1);
  }
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: config.databaseUrl });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
}

const { get, all, run, insert, isPg, closeDb } = await import('./db.js');
const { hashPassword, validatePassword } = await import('./auth.js');
const { nowISO, localDay, addDays, notify } = await import('./services/common.js');
const inv = await import('./services/inventory.js');
const tr = await import('./services/transfers.js');
const prod = await import('./services/products.js');
const rep = await import('./services/reports.js');

if ((await get('SELECT COUNT(*) AS c FROM users')).c > 0) {
  console.error('Database already contains users. Use --reset to start over.');
  process.exit(1);
}

const BRANCHES = [
  ['U1', 'Unit 1', 'Main Showroom, MG Road', '+91 90000 00001'],
  ['U2', 'Unit 2', 'Riverside Mall, 2nd Floor', '+91 90000 00002'],
  ['U3', 'Unit 3', 'Highway Warehouse Outlet', '+91 90000 00003'],
  ['U4', 'Unit 4', 'Old Town Gallery', '+91 90000 00004'],
  ['U5', 'Unit 5', 'Lakeview Plaza', '+91 90000 00005'],
];
for (const [code, name, address, phone] of BRANCHES) {
  await run('INSERT INTO branches (code,name,address,phone,active,created_at) VALUES (?,?,?,?,1,?)', code, name, address, phone, nowISO());
}

const addUser = (name, email, pw, roleId, branchId) => insert(
  'INSERT INTO users (name,email,password_hash,role_id,branch_id,active,created_at) VALUES (?,?,?,?,?,1,?)',
  name, email, hashPassword(pw), roleId, branchId, nowISO());

if (bootstrap) {
  const [email, password] = args.slice(args.indexOf('--bootstrap') + 1);
  if (!email || !password) { console.error('Usage: node server/seed.js --bootstrap EMAIL PASSWORD'); process.exit(1); }
  validatePassword(password);
  await addUser('Owner', email.toLowerCase(), password, 1, null);
  console.log(`Created 5 branches and admin ${email}. Add branch users from User Management.`);
  process.exit(0);
}

// ---------------------------------------------------------------- demo data
const ADMIN_PW = 'Admin@12345';
const BRANCH_PW = 'Branch@12345';
const STAFF_PW = 'Staff@12345';
const adminId = await addUser('Anita Rao (Owner)', 'owner@luxehome.test', ADMIN_PW, 1, null);
const managers = []; for (let i = 0; i < BRANCHES.length; i++) managers.push(await addUser(`Unit ${i + 1} Manager`, `unit${i + 1}@luxehome.test`, BRANCH_PW, 2, i + 1));
await addUser('Unit 1 Sales Staff', 'staff1@luxehome.test', STAFF_PW, 3, 1);
await addUser('Unit 2 Sales Staff', 'staff2@luxehome.test', STAFF_PW, 3, 2);
const userObj = async (id) => {
  const r = await get(`SELECT u.id, u.name, u.email, u.branch_id, r.name AS role, r.label AS role_label, r.permissions FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?`, id);
  return { ...r, permissions: JSON.parse(r.permissions) };
};
const admin = await userObj(adminId);
const mgr = []; for (const id of managers) mgr.push(await userObj(id)); // index = branch_id - 1

const SUPPLIERS = [
  ['Sleepwell Industries', 'Ramesh Iyer', '+91 98000 11111', 'sales@sleepwell.example'],
  ['Royal Timber Works', 'Suresh Nair', '+91 98000 22222', 'orders@royaltimber.example'],
  ['Comfort Seating Co.', 'Meera Shah', '+91 98000 33333', 'hello@comfortseating.example'],
  ['Urban Office Systems', 'Vikram Rao', '+91 98000 44444', 'b2b@urbanoffice.example'],
  ['Heritage Decor Imports', 'Neha Kapoor', '+91 98000 55555', 'trade@heritagedecor.example'],
];
for (const [n, c, p, e] of SUPPLIERS) await run('INSERT INTO suppliers (name, contact_person, phone, email, created_at) VALUES (?,?,?,?,?)', n, c, p, e, nowISO());

// [name, category, brand, supplierIdx(1-based), code, description, variants:[name, code, size, color, material, cost, price]]
const CATALOG = [
  ['Orthopedic Memory Foam Mattress', 'Mattresses', 'SleepWell', 1, 'MAT-ORT', 'Medium-firm 8-inch memory foam with breathable knit cover.', [
    ['Single', 'SGL', '72 x 36 in', 'White', 'Memory Foam', 8500, 12900], ['Queen', 'QN', '78 x 60 in', 'White', 'Memory Foam', 14500, 21900], ['King', 'KG', '78 x 72 in', 'White', 'Memory Foam', 17500, 26500]]],
  ['Pocket Spring Luxe Mattress', 'Mattresses', 'SleepWell', 1, 'MAT-PSL', 'Individually wrapped pocket springs with a plush euro-top.', [
    ['Queen', 'QN', '78 x 60 in', 'Ivory', 'Pocket Spring', 19500, 29900], ['King', 'KG', '78 x 72 in', 'Ivory', 'Pocket Spring', 23500, 35900]]],
  ['Kids Coir Mattress', 'Mattresses', 'DreamNest', 1, 'MAT-KID', 'Firm natural coir mattress for growing children.', [
    ['Single', 'SGL', '72 x 30 in', 'Blue', 'Coir', 4200, 6500]]],
  ['Oslo 3-Seater Sofa', 'Sofas', 'Nordhaus', 3, 'SOF-OSL', 'Scandinavian profile with solid oak legs and deep cushions.', [
    ['3-Seater / Grey', '3S-GRY', '84 x 34 x 32 in', 'Slate Grey', 'Fabric', 21000, 32900], ['3-Seater / Sand', '3S-SND', '84 x 34 x 32 in', 'Sand', 'Fabric', 21000, 32900],
    ['5-Seater', '5S-GRY', '108 x 34 x 32 in', 'Slate Grey', 'Fabric', 31000, 47900], ['L-Shape', 'LSH-GRY', '110 x 70 x 32 in', 'Slate Grey', 'Fabric', 38500, 58900]]],
  ['Chesterfield Classic Sofa', 'Sofas', 'Heritage', 3, 'SOF-CHS', 'Button-tufted chesterfield in full-grain leather.', [
    ['3-Seater / Tan', '3S-TAN', '88 x 36 x 30 in', 'Tan', 'Leather', 48000, 74900], ['3-Seater / Black', '3S-BLK', '88 x 36 x 30 in', 'Black', 'Leather', 48000, 74900]]],
  ['Milan Modular Sofa Set', 'Sofa Sets', 'Nordhaus', 3, 'SSET-MIL', '3+1+1 living room set with removable covers.', [
    ['3+1+1 / Beige', '311-BGE', 'Set of 3', 'Beige', 'Fabric', 52000, 79900], ['3+1+1 / Teal', '311-TEL', 'Set of 3', 'Teal', 'Velvet', 56000, 84900]]],
  ['Regal Wooden Sofa Set', 'Sofa Sets', 'Royal Timber', 2, 'SSET-RGL', 'Carved teak frame with cushioned seating, 3+1+1.', [
    ['3+1+1 / Walnut', '311-WLN', 'Set of 3', 'Walnut', 'Teak Wood', 61000, 94900]]],
  ['Aria Upholstered Bed', 'Beds', 'Royal Timber', 2, 'BED-ARI', 'Padded headboard bed with hydraulic storage.', [
    ['Queen', 'QN', '82 x 64 in', 'Charcoal', 'Engineered Wood / Fabric', 24000, 36900], ['King', 'KG', '82 x 76 in', 'Charcoal', 'Engineered Wood / Fabric', 28000, 42900]]],
  ['Heritage Teak Bed', 'Beds', 'Royal Timber', 2, 'BED-HTK', 'Solid teak platform bed with a slatted base.', [
    ['Single', 'SGL', '78 x 40 in', 'Natural Teak', 'Teak Wood', 14500, 21900], ['Queen', 'QN', '82 x 64 in', 'Natural Teak', 'Teak Wood', 26500, 39900], ['King', 'KG', '82 x 76 in', 'Natural Teak', 'Teak Wood', 31500, 46900]]],
  ['Contour 3-Door Wardrobe', 'Wardrobes', 'Royal Timber', 2, 'WRD-CT3', 'Three-door wardrobe with mirror and soft-close drawers.', [
    ['3-Door / Walnut', '3D-WLN', '72 x 21 x 84 in', 'Walnut', 'Engineered Wood', 19500, 29900], ['3-Door / White', '3D-WHT', '72 x 21 x 84 in', 'White', 'Engineered Wood', 19500, 29900]]],
  ['Grande 4-Door Sliding Wardrobe', 'Wardrobes', 'Royal Timber', 2, 'WRD-GR4', 'Sliding-door wardrobe with LED interior lighting.', [
    ['4-Door / Oak', '4D-OAK', '96 x 24 x 84 in', 'Oak', 'Engineered Wood', 32500, 49900]]],
  ['Haven 6-Seater Dining Table', 'Dining Tables', 'Heritage', 2, 'DIN-HV6', 'Solid sheesham wood dining table with six cushioned chairs.', [
    ['6-Seater / Walnut', '6S-WLN', '72 x 36 x 30 in', 'Walnut', 'Sheesham Wood', 27500, 41900], ['6-Seater / Natural', '6S-NAT', '72 x 36 x 30 in', 'Natural', 'Sheesham Wood', 27500, 41900]]],
  ['Marble-Top 4-Seater Dining Set', 'Dining Tables', 'Heritage', 5, 'DIN-MRB', 'Italian marble top on a brushed brass base.', [
    ['4-Seater', '4S-MRB', '48 x 30 x 30 in', 'White Marble', 'Marble / Brass', 33000, 49900]]],
  ['Executive Office Desk', 'Office Furniture', 'Urban Office', 4, 'OFF-EXD', 'L-shaped executive desk with cable management.', [
    ['180 cm / Walnut', '180-WLN', '71 x 30 x 30 in', 'Walnut', 'Engineered Wood', 15500, 23900], ['150 cm / Oak', '150-OAK', '59 x 28 x 30 in', 'Oak', 'Engineered Wood', 12500, 18900]]],
  ['ErgoMax Mesh Office Chair', 'Office Furniture', 'Urban Office', 4, 'OFF-EMX', 'Ergonomic mesh back with adjustable lumbar and headrest.', [
    ['Black', 'BLK', '26 x 26 x 46 in', 'Black', 'Mesh / Nylon', 5200, 8900], ['Grey', 'GRY', '26 x 26 x 46 in', 'Grey', 'Mesh / Nylon', 5200, 8900]]],
  ['Conference Table 8-Seater', 'Office Furniture', 'Urban Office', 4, 'OFF-CNF', 'Boardroom table with power and data grommets.', [
    ['8-Seater', '8S', '96 x 42 x 30 in', 'Dark Oak', 'Engineered Wood', 29500, 44900]]],
  ['Relax Manual Recliner', 'Recliners', 'Comfort Seating', 3, 'REC-RLX', 'Single-seat manual recliner with footrest.', [
    ['Brown', 'BRN', '36 x 38 x 40 in', 'Brown', 'Faux Leather', 11500, 17900], ['Grey', 'GRY', '36 x 38 x 40 in', 'Grey', 'Fabric', 10500, 16500]]],
  ['Power Motion Recliner Sofa', 'Recliners', 'Comfort Seating', 3, 'REC-PWR', 'Electric 3-seater recliner with USB charging.', [
    ['3-Seater / Black', '3S-BLK', '84 x 38 x 40 in', 'Black', 'Leather', 52000, 79900]]],
  ['Windsor Dining Chair (Set of 2)', 'Chairs', 'Heritage', 2, 'CHR-WDS', 'Solid-wood spindle-back dining chairs, sold in pairs.', [
    ['Walnut', 'WLN', '18 x 20 x 36 in', 'Walnut', 'Rubber Wood', 4800, 7900], ['Natural', 'NAT', '18 x 20 x 36 in', 'Natural', 'Rubber Wood', 4800, 7900]]],
  ['Velvet Accent Chair', 'Chairs', 'Nordhaus', 3, 'CHR-VAC', 'Tub accent chair with gold-finish metal legs.', [
    ['Emerald', 'EMR', '28 x 28 x 31 in', 'Emerald', 'Velvet', 6200, 10900], ['Blush', 'BLS', '28 x 28 x 31 in', 'Blush Pink', 'Velvet', 6200, 10900]]],
  ['Rattan Lounge Chair', 'Chairs', 'Heritage', 5, 'CHR-RTN', 'Hand-woven rattan lounge chair with seat cushion.', [
    ['Natural', 'NAT', '30 x 30 x 32 in', 'Natural', 'Rattan', 7400, 12900]]],
  ['Walnut Console Table', 'Accessories & Decor', 'Heritage', 5, 'ACC-CON', 'Slim hallway console with two drawers.', [
    ['Walnut', 'WLN', '48 x 14 x 32 in', 'Walnut', 'Engineered Wood', 6800, 11900]]],
  ['Brass Arc Floor Lamp', 'Accessories & Decor', 'Heritage', 5, 'ACC-LMP', 'Arched floor lamp with marble base.', [
    ['Brass', 'BRS', '20 x 20 x 72 in', 'Brass', 'Metal / Marble', 3900, 7200]]],
  ['Orthopedic Pillow Pair', 'Accessories & Decor', 'SleepWell', 1, 'ACC-PIL', 'Cervical support memory foam pillows, pair.', [
    ['Standard', 'STD', '24 x 16 in', 'White', 'Memory Foam', 1100, 2400]]],
];

for (const [name, category, brand, supplierId, code, description, variants] of CATALOG) {
  await prod.createProduct(admin, {
    name, category, brand, description, supplier_id: supplierId,
    variants: variants.map(([vn, vc, size, color, material, cost, price]) => ({
      sku: `${code}-${vc}`, variant_name: vn, size, color, material, purchase_price: cost, selling_price: price,
      min_stock: cost > 30000 ? 2 : cost > 12000 ? 3 : 5,
    })),
  });
}

// deterministic PRNG so every seeded database looks the same
let seed = 20240607;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rint = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

const variants = await all(`SELECT v.id, v.sku, v.min_stock, v.selling_price, v.purchase_price, p.supplier_id, p.category FROM product_variants v JOIN products p ON p.id=v.product_id`);
const today = localDay();
const atFor = (day, offset = 0) => {
  if (day === today) return new Date(Date.now() - (60 - offset) * 60_000 * 3);
  return new Date(`${day}T${String(8 + Math.min(offset, 4)).padStart(2, '0')}:${String(rint(0, 59)).padStart(2, '0')}:00Z`);
};
const qtyOf = async (variantId, branchId) => (await get('SELECT qty FROM branch_inventory WHERE variant_id=? AND branch_id=?', variantId, branchId)).qty;
const bigTicket = (v) => v.purchase_price > 30000;
let inv_no = 1000;

const CUSTOMERS = ['Walk-in customer', 'R. Mehta', 'S. Pillai', 'Kavita Joshi', 'A. Fernandes', 'Hotel Orchid', 'N. Banerjee', 'P. Sinha', 'Cafe Linden', 'T. George'];
const startDay = addDays(today, -30);

// opening stock (30 days ago)
for (let b = 1; b <= 5; b++) {
  let n = 0;
  for (const v of variants) {
    const base = bigTicket(v) ? rint(1, 5) : rint(3, 16);
    const qty = rnd() < 0.08 ? 0 : base;
    if (!qty) continue;
    await inv.stockIn(mgr[b - 1], { branch_id: b, variant_id: v.id, qty, purchase_price: v.purchase_price, supplier_id: v.supplier_id, reference: `OPEN-U${b}-${++n}`, note: 'Opening stock' }, atFor(startDay, 0));
  }
}

const transferPlan = new Map(); // day -> [{ ... }]
const queueTransfer = (day, t) => { if (!transferPlan.has(day)) transferPlan.set(day, []); transferPlan.get(day).push(t); };
const advance = [];

async function makeTransfer(day, completeBy) {
  // choose a variant that some branch has plenty of and another is short of
  for (let attempt = 0; attempt < 40; attempt++) {
    const v = pick(variants);
    const from = rint(1, 5);
    let to = rint(1, 5);
    if (to === from) continue;
    const have = await qtyOf(v.id, from);
    if (have < 4 || await qtyOf(v.id, to) > 3) continue;
    const qty = Math.min(rint(2, 5), have - 1);
    const at = atFor(day, 1);
    const t = await tr.createTransfer(mgr[to - 1], { from_branch_id: from, items: [{ variant_id: v.id, qty }], note: 'Low stock at our showroom, please send.' }, at);
    advance.push({ id: t.id, from, to, steps: completeBy, day });
    return t;
  }
  return null;
}

for (let i = -29; i <= 0; i++) {
  const day = addDays(today, i);
  for (let b = 1; b <= 5; b++) {
    const m = mgr[b - 1];
    const weekend = [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());
    // sales
    const orders = rint(weekend ? 4 : 2, weekend ? 9 : 6);
    for (let o = 0; o < orders; o++) {
      const lines = [];
      for (let l = rint(1, 3); l > 0; l--) {
        const v = pick(variants);
        if (lines.some((x) => x.variant_id === v.id)) continue;
        const have = await qtyOf(v.id, b);
        if (have <= 0) continue;
        const qty = bigTicket(v) || rnd() < 0.7 ? 1 : Math.min(2, have);
        lines.push({ variant_id: v.id, qty: Math.min(qty, have) });
      }
      if (lines.length) {
        await inv.stockOut(m, { branch_id: b, reason: 'sale', invoice_no: `INV-U${b}-${++inv_no}`, customer_name: pick(CUSTOMERS), items: lines }, atFor(day, 2 + (o % 3)));
      }
    }
    // restock anything at/below minimum (most days)
    if (rnd() < 0.55) {
      const low = []; for (const v of variants) if (await qtyOf(v.id, b) <= v.min_stock) low.push(v);
      for (const v of low.slice(0, rint(1, 4))) {
        const q = bigTicket(v) ? rint(2, 5) : rint(6, 14);
        await inv.stockIn(m, { branch_id: b, variant_id: v.id, qty: q, purchase_price: v.purchase_price, supplier_id: v.supplier_id, reference: `PO-${day.replace(/-/g, '')}-U${b}-${v.id}` }, atFor(day, 1));
      }
    }
    // occasional damage / returns / corrections
    if (rnd() < 0.12) {
      const v = pick(variants);
      if (await qtyOf(v.id, b) > 1) await inv.adjustStock(m, { branch_id: b, variant_id: v.id, kind: 'damaged', qty: 1, reason: pick(['Scratched during unloading', 'Water damage in storage', 'Fabric torn on display']) }, atFor(day, 3));
    }
    if (rnd() < 0.08) {
      const v = pick(variants);
      await inv.adjustStock(m, { branch_id: b, variant_id: v.id, kind: 'returned', qty: 1, reason: 'Customer return (change of mind)' }, atFor(day, 4));
    }
    if (rnd() < 0.02) {
      const v = pick(variants);
      const cur = await qtyOf(v.id, b);
      if (cur > 0) await inv.adjustStock(m, { branch_id: b, variant_id: v.id, kind: 'correction', new_qty: cur - 1, reason: 'Stock count mismatch found during audit' }, atFor(day, 4));
    }
  }
  // transfers: request on some days, complete over the following days
  if (i < -3 && rnd() < 0.3) await makeTransfer(day, 3);
  for (const t of [...advance]) {
    if (t.steps === 0 || t.day >= day) continue;
    const at = atFor(day, 2);
    const stepNo = 4 - t.steps; // 1 approve, 2 dispatch, 3 receive
    try {
      if (stepNo === 1) await tr.approveTransfer(admin, t.id, at);
      else if (stepNo === 2) await tr.dispatchTransfer(mgr[t.from - 1], t.id, at);
      else await tr.receiveTransfer(mgr[t.to - 1], t.id, at);
      t.steps--;
    } catch (e) { // e.g. source ran out of stock before dispatch: leave the transfer as it is
      t.steps = 0;
    }
  }
}

// History is generated; drop the historic alert noise and store a report snapshot per past day
for (let i = -29; i <= -1; i++) await rep.generateDailyReports(addDays(today, i));
await run('DELETE FROM notifications');

// Live workflow examples at different stages (created "now")
const live = [];
for (let n = 0; n < 8 && live.length < 6; n++) {
  const t = await makeTransfer(today, 0);
  if (t) live.push(t);
}
advance.length = 0;
const stages = ['pending', 'approved', 'dispatched', 'reject', 'cancel', 'pending'];
for (const [i, t] of live.entries()) {
  const row = await get('SELECT from_branch_id AS f, to_branch_id AS d FROM stock_transfers WHERE id=?', t.id);
  const stage = stages[i];
  if (['approved', 'dispatched'].includes(stage)) await tr.approveTransfer(admin, t.id);
  if (stage === 'dispatched') await tr.dispatchTransfer(mgr[row.f - 1], t.id);
  if (stage === 'reject') await tr.rejectTransfer(mgr[row.f - 1], t.id, 'Needed for a confirmed customer order this week');
  if (stage === 'cancel') await tr.cancelTransfer(mgr[row.d - 1], t.id);
}

// alerts reflecting the current stock position
const worst = await all(`SELECT bi.branch_id, bi.qty, bi.min_stock, v.sku, p.name FROM branch_inventory bi JOIN product_variants v ON v.id=bi.variant_id
  JOIN products p ON p.id=v.product_id WHERE bi.qty <= bi.min_stock ORDER BY bi.qty, bi.branch_id LIMIT 14`);
for (const w of worst) {
  const bn = (await get('SELECT name FROM branches WHERE id=?', w.branch_id)).name;
  await notify({ type: w.qty === 0 ? 'out_of_stock' : 'low_stock', title: `${w.qty === 0 ? 'Out of stock' : 'Low stock'} at ${bn}`,
    body: `${w.name} · ${w.sku}${w.qty ? `: ${w.qty} left (minimum ${w.min_stock})` : ''}`, link: `#/inventory?q=${w.sku}`, branchId: w.branch_id });
}
await rep.generateDailyReports(addDays(today, -1)); // refresh yesterday so it matches the final ledger

// consistency check: ledger must equal on-hand stock
const bad = (await get(`SELECT COUNT(*) AS c FROM branch_inventory bi WHERE qty <> COALESCE((SELECT SUM(qty_change) FROM inventory_transactions t WHERE t.variant_id=bi.variant_id AND t.branch_id=bi.branch_id),0)`)).c;
if (bad) throw new Error(`Ledger mismatch on ${bad} rows`);

const c = async (t) => (await get(`SELECT COUNT(*) AS c FROM ${t}`)).c;
console.log(`Seeded ${await c('branches')} branches, ${await c('products')} products, ${await c('product_variants')} variants, ${await c('inventory_transactions')} transactions, ${await c('sales')} sales, ${await c('stock_transfers')} transfers.`);
console.log('\nDemo logins:');
console.log(`  Admin     owner@luxehome.test   / ${ADMIN_PW}`);
console.log(`  Unit 1-5  unit1..unit5@luxehome.test / ${BRANCH_PW}  (branch managers)`);
console.log(`  Staff     staff1@luxehome.test, staff2@luxehome.test / ${STAFF_PW}`);
await closeDb();
