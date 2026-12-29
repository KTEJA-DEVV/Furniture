import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config.js';
import { sqliteSchema, pgSchema } from './schema.js';

/*
 * One small async database API over two engines:
 *   - PostgreSQL (when DATABASE_URL is set): used on Vercel and any managed-Postgres host
 *   - SQLite via node:sqlite (default): local development, tests and single-server hosts
 * SQL in this codebase uses `?` placeholders and the portable subset of both dialects (see test/sql-portability.test.js).
 *
 *   get(sql, ...p)    first row or undefined          all(sql, ...p)   array of rows
 *   run(sql, ...p)    { changes }                     insert(sql, ...p) new integer id
 *   tx(async () => …) one transaction; nested calls become savepoints
 */

export const isPg = !!config.databaseUrl;
export const dialect = isPg ? 'pg' : 'sqlite';
const als = new AsyncLocalStorage(); // carries the current transaction so concurrent requests never share one

let pool = null;
let sqlite = null;
export let rawSqlite = null; // exposed only for VACUUM INTO backups

if (isPg) {
  const pg = (await import('pg')).default;
  pg.types.setTypeParser(20, (v) => Number(v)); // bigint (COUNT/SUM) -> number
  pg.types.setTypeParser(1700, (v) => parseFloat(v)); // numeric -> number
  const opts = { connectionString: config.databaseUrl, max: config.pgPoolMax, idleTimeoutMillis: 10_000 };
  if (process.env.PGSSL === 'disable') opts.ssl = false; // otherwise sslmode in the URL decides
  pool = new pg.Pool(opts);
} else {
  const { DatabaseSync } = await import('node:sqlite');
  if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  sqlite = new DatabaseSync(config.dbPath);
  rawSqlite = sqlite;
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
}

const cache = new Map();
const stmt = (sql) => {
  let s = cache.get(sql);
  if (!s) { s = sqlite.prepare(sql); cache.set(sql, s); }
  return s;
};
const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
const pgExec = (sql, params) => (als.getStore()?.client ?? pool).query(toPg(sql), params);

export async function get(sql, ...p) {
  if (isPg) return (await pgExec(sql, p)).rows[0];
  return stmt(sql).get(...p);
}
export async function all(sql, ...p) {
  if (isPg) return (await pgExec(sql, p)).rows;
  return stmt(sql).all(...p);
}
export async function run(sql, ...p) {
  if (isPg) return { changes: (await pgExec(sql, p)).rowCount };
  return { changes: stmt(sql).run(...p).changes };
}
/** INSERT that returns the generated integer id (tables whose key column is `id`). */
export async function insert(sql, ...p) {
  if (isPg) return Number((await pgExec(`${sql} RETURNING id`, p)).rows[0].id);
  return Number(stmt(sql).run(...p).lastInsertRowid);
}

/**
 * Locks one stock row until the transaction ends, so check-then-write logic (duplicate invoice references,
 * manual corrections) cannot race. SQLite already serialises writers with BEGIN IMMEDIATE, so it is a no-op there.
 */
export async function lockStockRow(variantId, branchId) {
  if (!isPg) return;
  await run('SELECT 1 FROM branch_inventory WHERE variant_id=? AND branch_id=? FOR UPDATE', variantId, branchId);
}

/** Runs fn inside a transaction. SQLite takes the write lock up-front (BEGIN IMMEDIATE); Postgres uses row locks. */
export async function tx(fn) {
  const ctx = als.getStore();
  if (ctx) { // nested: savepoint
    const sp = `sp${++ctx.n}`;
    await execRaw(ctx, `SAVEPOINT ${sp}`);
    try {
      const r = await fn();
      await execRaw(ctx, `RELEASE SAVEPOINT ${sp}`);
      return r;
    } catch (e) {
      await execRaw(ctx, `ROLLBACK TO SAVEPOINT ${sp}`);
      await execRaw(ctx, `RELEASE SAVEPOINT ${sp}`);
      throw e;
    }
  }
  const client = isPg ? await pool.connect() : null;
  const c = { client, n: 0 };
  try {
    await execRaw(c, isPg ? 'BEGIN' : 'BEGIN IMMEDIATE');
    let r;
    try { r = await als.run(c, fn); } catch (e) { try { await execRaw(c, 'ROLLBACK'); } catch { /* connection already gone */ } throw e; }
    await execRaw(c, 'COMMIT');
    return r;
  } finally {
    client?.release();
  }
}
const execRaw = async (c, sql) => { if (isPg) await c.client.query(sql); else sqlite.exec(sql); };

// ---- schema + reference data (runs once per process, safe to run concurrently on cold starts) ------------------
const ROLE_SEED = [
  [1, 'admin', 'Super Admin / Owner', ['*']],
  [2, 'branch_manager', 'Branch Manager', ['stock.in', 'stock.out', 'stock.adjust', 'transfer.request', 'transfer.manage', 'reports.view', 'inventory.threshold']],
  [3, 'branch_staff', 'Branch Staff', ['stock.in', 'stock.out', 'transfer.request', 'reports.view']],
];
const ROLE_SQL = `INSERT INTO roles (id,name,label,permissions) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label, permissions=excluded.permissions`;

if (isPg) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(727201)'); // serialise concurrent cold starts
    // Re-apply the (idempotent) schema only when it changed, so routine cold starts take no table locks.
    const version = (await import('node:crypto')).createHash('sha256').update(pgSchema).digest('hex').slice(0, 16);
    const exists = (await client.query(`SELECT to_regclass('public.settings') AS t`)).rows[0].t;
    const current = exists ? (await client.query(`SELECT value FROM settings WHERE key='schema_version'`)).rows[0]?.value : null;
    if (current !== version) {
      await client.query(pgSchema);
      await client.query(`INSERT INTO settings (key, value) VALUES ('schema_version', $1) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [version]);
    }
    for (const [id, name, label, perms] of ROLE_SEED) await client.query(toPg(ROLE_SQL), [id, name, label, JSON.stringify(perms)]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
} else {
  sqlite.exec(sqliteSchema);
  for (const [id, name, label, perms] of ROLE_SEED) sqlite.prepare(ROLE_SQL).run(id, name, label, JSON.stringify(perms));
}

export async function closeDb() { if (pool) await pool.end(); }
