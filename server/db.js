import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, label TEXT NOT NULL, permissions TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL UNIQUE, address TEXT, phone TEXT,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, role_id INTEGER NOT NULL REFERENCES roles(id),
  branch_id INTEGER REFERENCES branches(id), active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, last_login_at TEXT,
  CHECK ((branch_id IS NULL) = (role_id = 1))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, contact_person TEXT, phone TEXT, email TEXT, address TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, brand TEXT, description TEXT,
  image_url TEXT, supplier_id INTEGER REFERENCES suppliers(id), archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS product_variants (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
  sku TEXT NOT NULL UNIQUE COLLATE NOCASE, variant_name TEXT NOT NULL, size TEXT, color TEXT, material TEXT,
  purchase_price REAL NOT NULL CHECK (purchase_price >= 0), selling_price REAL NOT NULL CHECK (selling_price >= 0),
  min_stock INTEGER NOT NULL DEFAULT 5 CHECK (min_stock >= 0), archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_variants_product ON product_variants(product_id);
CREATE TABLE IF NOT EXISTS branch_inventory (
  variant_id INTEGER NOT NULL REFERENCES product_variants(id), branch_id INTEGER NOT NULL REFERENCES branches(id),
  qty INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0), min_stock INTEGER NOT NULL DEFAULT 5 CHECK (min_stock >= 0),
  updated_at TEXT NOT NULL, PRIMARY KEY (variant_id, branch_id)
);
CREATE INDEX IF NOT EXISTS ix_inv_branch ON branch_inventory(branch_id);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL REFERENCES branches(id), invoice_no TEXT NOT NULL,
  customer_name TEXT, total REAL NOT NULL, user_id INTEGER REFERENCES users(id), day TEXT NOT NULL,
  created_at TEXT NOT NULL, UNIQUE (branch_id, invoice_no)
);
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id), variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  qty INTEGER NOT NULL CHECK (qty > 0), unit_price REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_transfers (
  id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE,
  from_branch_id INTEGER NOT NULL REFERENCES branches(id), to_branch_id INTEGER NOT NULL REFERENCES branches(id),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','dispatched','received','rejected','cancelled')),
  note TEXT, reject_reason TEXT,
  requested_by INTEGER REFERENCES users(id), approved_by INTEGER REFERENCES users(id),
  dispatched_by INTEGER REFERENCES users(id), received_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL, approved_at TEXT, dispatched_at TEXT, received_at TEXT, updated_at TEXT NOT NULL,
  CHECK (from_branch_id <> to_branch_id)
);
CREATE TABLE IF NOT EXISTS stock_transfer_items (
  id INTEGER PRIMARY KEY, transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id),
  variant_id INTEGER NOT NULL REFERENCES product_variants(id), qty INTEGER NOT NULL CHECK (qty > 0),
  UNIQUE (transfer_id, variant_id)
);
CREATE TABLE IF NOT EXISTS transfer_events (
  id INTEGER PRIMARY KEY, transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id), status TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id), user_name TEXT, note TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_transactions (
  id INTEGER PRIMARY KEY,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id), branch_id INTEGER NOT NULL REFERENCES branches(id),
  type TEXT NOT NULL CHECK (type IN ('STOCK_IN','SALE','REMOVAL','DAMAGED','MISSING','RETURN','CORRECTION','TRANSFER_OUT','TRANSFER_IN')),
  qty_change INTEGER NOT NULL CHECK (qty_change <> 0), prev_qty INTEGER NOT NULL, new_qty INTEGER NOT NULL CHECK (new_qty >= 0),
  unit_price REAL, reference TEXT, supplier_id INTEGER REFERENCES suppliers(id), reason TEXT, note TEXT,
  transfer_id INTEGER REFERENCES stock_transfers(id), sale_id INTEGER REFERENCES sales(id),
  user_id INTEGER REFERENCES users(id), day TEXT NOT NULL, created_at TEXT NOT NULL,
  CHECK (new_qty = prev_qty + qty_change)
);
CREATE INDEX IF NOT EXISTS ix_tx_branch_day ON inventory_transactions(branch_id, day);
CREATE INDEX IF NOT EXISTS ix_tx_variant ON inventory_transactions(variant_id, branch_id);
CREATE INDEX IF NOT EXISTS ix_tx_day ON inventory_transactions(day);
CREATE TRIGGER IF NOT EXISTS tx_no_update BEFORE UPDATE ON inventory_transactions
  BEGIN SELECT RAISE(ABORT, 'inventory_transactions are append-only'); END;
CREATE TRIGGER IF NOT EXISTS tx_no_delete BEFORE DELETE ON inventory_transactions
  BEGIN SELECT RAISE(ABORT, 'inventory_transactions are append-only'); END;
CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY, user_id INTEGER, user_name TEXT, role TEXT, branch_id INTEGER,
  action TEXT NOT NULL, entity TEXT, entity_id TEXT, prev_qty INTEGER, new_qty INTEGER, details TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_log_created ON activity_logs(created_at);
CREATE TRIGGER IF NOT EXISTS log_no_update BEFORE UPDATE ON activity_logs
  BEGIN SELECT RAISE(ABORT, 'activity_logs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS log_no_delete BEFORE DELETE ON activity_logs
  BEGIN SELECT RAISE(ABORT, 'activity_logs are append-only'); END;
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY, audience TEXT NOT NULL CHECK (audience IN ('admin','branch')),
  branch_id INTEGER REFERENCES branches(id), type TEXT NOT NULL, title TEXT NOT NULL, body TEXT, link TEXT,
  dedupe_key TEXT, is_read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notif ON notifications(audience, branch_id, is_read);
CREATE UNIQUE INDEX IF NOT EXISTS ux_notif_dedupe ON notifications(dedupe_key, audience, branch_id) WHERE dedupe_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS daily_reports (
  id INTEGER PRIMARY KEY, report_day TEXT NOT NULL, branch_id INTEGER NOT NULL, data TEXT NOT NULL,
  generated_at TEXT NOT NULL, UNIQUE (report_day, branch_id)
);
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT NOT NULL, user_id INTEGER NOT NULL, response TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (key, user_id)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;
db.exec(SCHEMA);

// ---- helpers -------------------------------------------------------------
const cache = new Map();
const stmt = (sql) => {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
};
export const get = (sql, ...p) => stmt(sql).get(...p);
export const all = (sql, ...p) => stmt(sql).all(...p);
export const run = (sql, ...p) => stmt(sql).run(...p);

let depth = 0;
/** Runs fn inside a transaction (BEGIN IMMEDIATE takes the write lock up-front); nested calls use savepoints. */
export function tx(fn) {
  if (depth > 0) {
    const sp = `sp${depth}`;
    db.exec(`SAVEPOINT ${sp}`);
    depth++;
    try {
      const r = fn();
      depth--;
      db.exec(`RELEASE ${sp}`);
      return r;
    } catch (e) {
      depth--;
      db.exec(`ROLLBACK TO ${sp}`);
      db.exec(`RELEASE ${sp}`);
      throw e;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  depth = 1;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  } finally {
    depth = 0;
  }
}

// Roles are fixed reference data (id 1 must be the admin; enforced by the users CHECK constraint).
const ROLE_SEED = [
  [1, 'admin', 'Super Admin / Owner', ['*']],
  [2, 'branch_manager', 'Branch Manager', ['stock.in', 'stock.out', 'stock.adjust', 'transfer.request', 'transfer.manage', 'reports.view', 'inventory.threshold']],
  [3, 'branch_staff', 'Branch Staff', ['stock.in', 'stock.out', 'transfer.request', 'reports.view']],
];
for (const [id, name, label, perms] of ROLE_SEED) {
  db.prepare('INSERT INTO roles (id,name,label,permissions) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label, permissions=excluded.permissions')
    .run(id, name, label, JSON.stringify(perms));
}
