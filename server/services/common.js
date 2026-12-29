import { config } from '../config.js';
import { get, all, run } from '../db.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const nowISO = (d = new Date()) => d.toISOString();

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
/** Business day (YYYY-MM-DD) in the configured timezone. */
export const localDay = (d = new Date()) => dayFmt.format(d);
export const localTime = (d = new Date()) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export const can = (user, perm) => user.permissions.includes('*') || user.permissions.includes(perm);
export const isAdmin = (user) => user.role === 'admin';

/** Append an entry to the immutable audit trail. */
export async function logActivity(user, action, { entity = null, entityId = null, branchId = null, prevQty = null, newQty = null, details = null, at = new Date() } = {}) {
  await run(
    `INSERT INTO activity_logs (user_id, user_name, role, branch_id, action, entity, entity_id, prev_qty, new_qty, details, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    user?.id ?? null, user?.name ?? 'System', user?.role ?? 'system', branchId ?? user?.branch_id ?? null, action, entity,
    entityId == null ? null : String(entityId), prevQty, newQty, details ? JSON.stringify(details) : null, nowISO(at),
  );
}

/**
 * Create notifications. `admin` notifies the owner (all branches), `branch` notifies users of branchId.
 * dedupeKey prevents the same alert being created twice.
 */
export async function notify({ type, title, body = null, link = null, branchId = null, admin = true, branch = true, dedupeKey = null, at = new Date() }) {
  const ins = (audience, bid) => run(
    `INSERT INTO notifications (audience, branch_id, type, title, body, link, dedupe_key, created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
    audience, bid, type, title, body, link, dedupeKey, nowISO(at),
  );
  if (admin) await ins('admin', branchId);
  if (branch && branchId) await ins('branch', branchId);
}

export const getSetting = async (key, fallback = null) => (await get('SELECT value FROM settings WHERE key=?', key))?.value ?? fallback;
export const setSetting = async (key, value) =>
  await run('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, String(value));

export const branchName = async (id) => (await get('SELECT name FROM branches WHERE id=?', id))?.name ?? `Branch ${id}`;
export const allBranches = async () => await all('SELECT * FROM branches WHERE active=1 ORDER BY id');

/**
 * Decide which branch an operation applies to. Branch users are locked to their own branch;
 * the admin must name an existing branch.
 */
export async function resolveBranch(user, requested) {
  const req = requested == null || requested === '' ? null : Number(requested);
  if (!isAdmin(user)) {
    if (req != null && req !== user.branch_id) throw new HttpError(403, 'You can only access your own branch');
    return user.branch_id;
  }
  if (!Number.isInteger(req)) throw new HttpError(400, 'branch_id is required');
  const b = await get('SELECT id, active FROM branches WHERE id=?', req);
  if (!b) throw new HttpError(404, 'Branch not found');
  if (!b.active) throw new HttpError(409, 'Branch is inactive');
  return req;
}

/** For read endpoints: branch users are forced to their branch; admin may pass optional branch filter. */
export function scopeBranch(user, requested) {
  if (!isAdmin(user)) {
    if (requested != null && requested !== '' && Number(requested) !== user.branch_id) throw new HttpError(403, 'You can only access your own branch');
    return user.branch_id;
  }
  return requested == null || requested === '' || requested === 'all' ? null : Number(requested);
}

// ---- validation helpers (all request input is validated server-side) --------
export const v = {
  str(x, name, { required = true, max = 200, min = 0 } = {}) {
    if (x == null || x === '') {
      if (required) throw new HttpError(400, `${name} is required`);
      return null;
    }
    if (typeof x !== 'string') throw new HttpError(400, `${name} must be text`);
    const s = x.trim();
    if (required && !s) throw new HttpError(400, `${name} is required`);
    if (s.length > max) throw new HttpError(400, `${name} is too long (max ${max})`);
    if (s.length < min) throw new HttpError(400, `${name} is too short (min ${min})`);
    return s || null;
  },
  int(x, name, { min = 1, max = 1_000_000, required = true } = {}) {
    if (x == null || x === '') {
      if (required) throw new HttpError(400, `${name} is required`);
      return null;
    }
    const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
    if (!Number.isInteger(n)) throw new HttpError(400, `${name} must be a whole number`);
    if (n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}`);
    return n;
  },
  num(x, name, { min = 0, max = 1e9, required = true } = {}) {
    if (x == null || x === '') {
      if (required) throw new HttpError(400, `${name} is required`);
      return null;
    }
    const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new HttpError(400, `${name} must be a number`);
    if (n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}`);
    return Math.round(n * 100) / 100;
  },
  oneOf(x, name, list, { required = true } = {}) {
    if (x == null || x === '') {
      if (required) throw new HttpError(400, `${name} is required`);
      return null;
    }
    if (!list.includes(x)) throw new HttpError(400, `${name} must be one of: ${list.join(', ')}`);
    return x;
  },
  email(x) {
    const s = v.str(x, 'email', { max: 254 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, 'email is invalid');
    return s;
  },
  day(x, name) {
    if (!isDay(x)) throw new HttpError(400, `${name} must be a date (YYYY-MM-DD)`);
    return x;
  },
  arr(x, name, { min = 1, max = 100 } = {}) {
    if (!Array.isArray(x) || x.length < min) throw new HttpError(400, `${name} must contain at least ${min} item(s)`);
    if (x.length > max) throw new HttpError(400, `${name} has too many items (max ${max})`);
    return x;
  },
};

/** Case-insensitive "contains" search over several columns; portable across SQLite and PostgreSQL. */
export function searchClause(cols, term) {
  const like = `%${String(term).toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
  return { sql: `(${cols.map((c) => `LOWER(${c}) LIKE ? ESCAPE '\\'`).join(' OR ')})`, args: cols.map(() => like) };
}

export const CATEGORIES = [
  'Mattresses', 'Sofas', 'Sofa Sets', 'Beds', 'Wardrobes', 'Dining Tables', 'Office Furniture', 'Recliners', 'Chairs', 'Accessories & Decor',
];
