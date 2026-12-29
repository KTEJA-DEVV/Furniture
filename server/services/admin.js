import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { rawSqlite, isPg, get, all, run, insert, tx } from '../db.js';
import { HttpError, v, nowISO, logActivity, isAdmin, getSetting, setSetting, searchClause } from './common.js';
import { hashPassword, validatePassword, revokeUserSessions } from '../auth.js';

// ---- users ---------------------------------------------------------------------------------
export const listUsers = async () => await all(
  `SELECT u.id, u.name, u.email, u.active, u.created_at, u.last_login_at, u.role_id, r.name AS role, r.label AS role_label, u.branch_id, b.name branch_name
     FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN branches b ON b.id=u.branch_id ORDER BY u.role_id, u.branch_id, u.name`);

async function userInput(b, { creating }) {
  const roleId = v.int(b.role_id, 'Role', { min: 1, max: 3 });
  let branchId = v.int(b.branch_id, 'Branch', { required: roleId !== 1 });
  if (roleId === 1) branchId = null;
  else if (!await get('SELECT 1 x FROM branches WHERE id=?', branchId)) throw new HttpError(404, 'Branch not found');
  const out = { name: v.str(b.name, 'Name', { max: 100 }), email: v.email(b.email), roleId, branchId, active: b.active === false || b.active === 0 ? 0 : 1 };
  if (creating || b.password) { validatePassword(b.password); out.password = b.password; }
  return out;
}

export async function createUser(actor, b) {
  const u = await userInput(b, { creating: true });
  return await tx(async () => {
    if (await get('SELECT 1 x FROM users WHERE email=?', u.email)) throw new HttpError(409, 'A user with this email already exists');
    const id = (await insert('INSERT INTO users (name,email,password_hash,role_id,branch_id,active,created_at) VALUES (?,?,?,?,?,?,?)',
      u.name, u.email, hashPassword(u.password), u.roleId, u.branchId, u.active, nowISO()));
    await logActivity(actor, 'user.created', { entity: 'user', entityId: id, details: { email: u.email, role_id: u.roleId, branch_id: u.branchId } });
    return { id };
  });
}

export async function updateUser(actor, id, b) {
  const u = await userInput(b, { creating: false });
  return await tx(async () => {
    const cur = await get('SELECT id, role_id, active FROM users WHERE id=?', id);
    if (!cur) throw new HttpError(404, 'User not found');
    if (id === actor.id && (u.roleId !== 1 || !u.active)) throw new HttpError(409, 'You cannot demote or deactivate your own account');
    if (await get('SELECT 1 x FROM users WHERE email=? AND id<>?', u.email, id)) throw new HttpError(409, 'A user with this email already exists');
    if (cur.role_id === 1 && (u.roleId !== 1 || !u.active) &&
        (await get('SELECT COUNT(*) c FROM users WHERE role_id=1 AND active=1 AND id<>?', id)).c === 0) throw new HttpError(409, 'At least one active admin is required');
    await run('UPDATE users SET name=?, email=?, role_id=?, branch_id=?, active=? WHERE id=?', u.name, u.email, u.roleId, u.branchId, u.active, id);
    if (u.password) await run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(u.password), id);
    if (u.password || !u.active || u.roleId !== cur.role_id) await revokeUserSessions(id);
    await logActivity(actor, 'user.updated', { entity: 'user', entityId: id, details: { email: u.email, role_id: u.roleId, branch_id: u.branchId, active: u.active, password_reset: !!u.password } });
    return { id };
  });
}

// ---- branches -----------------------------------------------------------------------------
export const listBranches = async (user) => await all(
  `SELECT b.*, (SELECT COUNT(*) FROM users u WHERE u.branch_id=b.id AND u.active=1) AS user_count,
          (SELECT COALESCE(SUM(qty),0) FROM branch_inventory WHERE branch_id=b.id) AS total_qty,
          (SELECT COALESCE(SUM(bi.qty*v.purchase_price),0) FROM branch_inventory bi JOIN product_variants v ON v.id=bi.variant_id WHERE bi.branch_id=b.id) AS stock_value
     FROM branches b ${isAdmin(user) ? '' : 'WHERE b.id=' + Number(user.branch_id)} ORDER BY b.id`);

export async function saveBranch(actor, b, id = null) {
  const f = {
    name: v.str(b.name, 'Branch name', { max: 80 }), code: v.str(b.code, 'Branch code', { max: 20 }).toUpperCase(),
    address: v.str(b.address, 'Address', { required: false, max: 300 }), phone: v.str(b.phone, 'Phone', { required: false, max: 40 }),
    active: b.active === false || b.active === 0 ? 0 : 1,
  };
  return await tx(async () => {
    if (await get('SELECT 1 x FROM branches WHERE (LOWER(name)=LOWER(?) OR code=?) AND id<>?', f.name, f.code, id ?? -1)) throw new HttpError(409, 'Branch name or code already exists');
    if (id) {
      if (!await get('SELECT 1 x FROM branches WHERE id=?', id)) throw new HttpError(404, 'Branch not found');
      await run('UPDATE branches SET name=?, code=?, address=?, phone=?, active=? WHERE id=?', f.name, f.code, f.address, f.phone, f.active, id);
    } else {
      id = (await insert('INSERT INTO branches (code,name,address,phone,active,created_at) VALUES (?,?,?,?,?,?)', f.code, f.name, f.address, f.phone, f.active, nowISO()));
      await run(`INSERT INTO branch_inventory (variant_id, branch_id, qty, min_stock, updated_at) SELECT id, CAST(? AS INTEGER), 0, min_stock, CAST(? AS TEXT) FROM product_variants`, id, nowISO());
    }
    await logActivity(actor, 'branch.saved', { entity: 'branch', entityId: id, branchId: id, details: f });
    return { id };
  });
}

// ---- notifications -----------------------------------------------------------------------------
const nScope = (user) => (isAdmin(user) ? { sql: "audience='admin'", args: [] } : { sql: "audience='branch' AND branch_id=?", args: [user.branch_id] });

export async function listNotifications(user, { unread = false, limit = 100 } = {}) {
  const s = nScope(user);
  const rows = await all(
    `SELECT n.*, b.name AS branch_name FROM notifications n LEFT JOIN branches b ON b.id=n.branch_id WHERE ${s.sql} ${unread ? 'AND is_read=0' : ''} ORDER BY n.id DESC LIMIT ?`, ...s.args, limit);
  const unreadCount = (await get(`SELECT COUNT(*) c FROM notifications WHERE ${s.sql} AND is_read=0`, ...s.args)).c;
  return { items: rows, unread: unreadCount };
}
export async function markRead(user, ids) {
  const s = nScope(user);
  if (ids === 'all') return (await run(`UPDATE notifications SET is_read=1 WHERE ${s.sql} AND is_read=0`, ...s.args)).changes;
  let n = 0;
  for (const id of v.arr(ids, 'ids', { max: 500 })) n += (await run(`UPDATE notifications SET is_read=1 WHERE id=? AND ${s.sql}`, Number(id), ...s.args)).changes;
  return n;
}

// ---- audit log (admin only) ------------------------------------------------------------------------
export async function listActivity(f = {}) {
  const where = ['1=1'];
  const args = [];
  if (f.branch_id) { where.push('a.branch_id=?'); args.push(f.branch_id); }
  if (f.user_id) { where.push('a.user_id=?'); args.push(Number(f.user_id)); }
  if (f.action) { where.push('a.action LIKE ?'); args.push(`${f.action}%`); }
  if (f.from) { where.push('a.created_at >= ?'); args.push(f.from); }
  if (f.to) { where.push('a.created_at < ?'); args.push(`${f.to}T99`); }
  if (f.q) { const c = searchClause(['a.user_name', 'a.entity_id', 'a.details'], f.q); where.push(c.sql); args.push(...c.args); }
  return await all(
    `SELECT a.*, b.name AS branch_name FROM activity_logs a LEFT JOIN branches b ON b.id=a.branch_id WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ${Math.min(Number(f.limit) || 500, 5000)}`, ...args);
}
export const myActivity = async (user) => await all(
  `SELECT a.action, a.entity, a.entity_id, a.prev_qty, a.new_qty, a.details, a.created_at FROM activity_logs a WHERE a.user_id=? ORDER BY a.id DESC LIMIT 30`, user.id);

// ---- settings & backups ----------------------------------------------------------------------------
export const SETTING_KEYS = { company_name: 'LuxeHome Furniture', currency_symbol: '₹', default_min_stock: '5' };
export async function getSettings() {
  const out = {};
  for (const [k, d] of Object.entries(SETTING_KEYS)) out[k] = await getSetting(k, d);
  return out;
}
export async function saveSettings(actor, b) {
  const clean = {
    company_name: v.str(b.company_name, 'Company name', { max: 80 }),
    currency_symbol: v.str(b.currency_symbol, 'Currency symbol', { max: 4 }),
    default_min_stock: String(v.int(b.default_min_stock, 'Default minimum stock', { min: 0, max: 10000 })),
  };
  await tx(async () => {
    for (const [k, val] of Object.entries(clean)) await setSetting(k, val);
    await logActivity(actor, 'settings.updated', { entity: 'settings', details: clean });
  });
  return await getSettings();
}

export async function createBackup(actor = null) {
  if (isPg) throw new HttpError(409, 'Backups are handled by your PostgreSQL provider (enable point-in-time recovery or scheduled backups there).');
  if (config.dbPath === ':memory:') throw new HttpError(409, 'Backups are unavailable for in-memory databases');
  fs.mkdirSync(config.backupDir, { recursive: true });
  const name = `inventory-${nowISO().replace(/[:.]/g, '-')}.db`;
  const file = path.join(config.backupDir, name);
  rawSqlite.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); // consistent snapshot, safe while the app is running
  const files = fs.readdirSync(config.backupDir).filter((f) => f.endsWith('.db')).sort();
  for (const old of files.slice(0, Math.max(0, files.length - config.backupKeep))) fs.unlinkSync(path.join(config.backupDir, old));
  await logActivity(actor, 'backup.created', { entity: 'backup', entityId: name });
  return { name, size: fs.statSync(file).size };
}
export async function listBackups() {
  if (!fs.existsSync(config.backupDir)) return [];
  return fs.readdirSync(config.backupDir).filter((f) => f.endsWith('.db')).sort().reverse()
    .map((name) => ({ name, size: fs.statSync(path.join(config.backupDir, name)).size, created_at: fs.statSync(path.join(config.backupDir, name)).mtime.toISOString() }));
}

export const branchLookup = async () => await all('SELECT id, name, code FROM branches WHERE active=1 ORDER BY id');
export async function changeOwnPassword(user, newPassword) {
  await run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(newPassword), user.id);
  await logActivity(user, 'user.password_changed', { entity: 'user', entityId: user.id });
}
