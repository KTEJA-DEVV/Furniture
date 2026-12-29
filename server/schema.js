// Database schema for both engines. SQLite (local, tests, single-server hosts) and PostgreSQL (Vercel etc.)
// share one logical design; only DDL syntax differs.

const BASE = `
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
__TX_TRIGGERS__
CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY, user_id INTEGER, user_name TEXT, role TEXT, branch_id INTEGER,
  action TEXT NOT NULL, entity TEXT, entity_id TEXT, prev_qty INTEGER, new_qty INTEGER, details TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_log_created ON activity_logs(created_at);
__LOG_TRIGGERS__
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
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS uploads (
  name TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const SQLITE_TX_TRIGGERS = `CREATE TRIGGER IF NOT EXISTS tx_no_update BEFORE UPDATE ON inventory_transactions
  BEGIN SELECT RAISE(ABORT, 'inventory_transactions are append-only'); END;
CREATE TRIGGER IF NOT EXISTS tx_no_delete BEFORE DELETE ON inventory_transactions
  BEGIN SELECT RAISE(ABORT, 'inventory_transactions are append-only'); END;
`;
const SQLITE_LOG_TRIGGERS = `CREATE TRIGGER IF NOT EXISTS log_no_update BEFORE UPDATE ON activity_logs
  BEGIN SELECT RAISE(ABORT, 'activity_logs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS log_no_delete BEFORE DELETE ON activity_logs
  BEGIN SELECT RAISE(ABORT, 'activity_logs are append-only'); END;
`;

export const sqliteSchema = BASE.replace('__TX_TRIGGERS__', SQLITE_TX_TRIGGERS).replace('__LOG_TRIGGERS__', SQLITE_LOG_TRIGGERS);

// PostgreSQL: SERIAL keys, DOUBLE PRECISION, BYTEA, function-based append-only triggers.
const PG_TRIGGERS = `
CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% are append-only', TG_TABLE_NAME; END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS tx_no_change ON inventory_transactions;
CREATE TRIGGER tx_no_change BEFORE UPDATE OR DELETE ON inventory_transactions FOR EACH ROW EXECUTE FUNCTION forbid_change();
DROP TRIGGER IF EXISTS log_no_change ON activity_logs;
CREATE TRIGGER log_no_change BEFORE UPDATE OR DELETE ON activity_logs FOR EACH ROW EXECUTE FUNCTION forbid_change();
`;

export const pgSchema = BASE
  .replace(/INTEGER PRIMARY KEY/g, 'SERIAL PRIMARY KEY')
  .replace(/\bREAL\b/g, 'DOUBLE PRECISION')
  .replace(/\bBLOB\b/g, 'BYTEA')
  .replace(/ COLLATE NOCASE/g, '')
  .replace('__TX_TRIGGERS__', '')
  .replace('__LOG_TRIGGERS__', '')
  + `\nCREATE UNIQUE INDEX IF NOT EXISTS ux_users_email ON users (LOWER(email));\n` + PG_TRIGGERS;
