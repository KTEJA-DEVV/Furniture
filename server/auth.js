import crypto from 'node:crypto';
import { config } from './config.js';
import { get, run, all } from './db.js';
import { HttpError, nowISO, logActivity } from './services/common.js';

// ---- passwords: scrypt with per-user random salt ------------------------------------
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
const DUMMY = hashPassword('dummy-password-for-timing');
export function verifyPassword(pw, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}
export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128) throw new HttpError(400, 'Password must be 8-128 characters');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw new HttpError(400, 'Password must contain letters and numbers');
}

// ---- brute-force protection (per IP + email) --------------------------------------------
const attempts = new Map();
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
function lockState(key) {
  const a = attempts.get(key);
  if (a && a.until > Date.now()) return a;
  if (a && a.until && a.until <= Date.now()) attempts.delete(key);
  return null;
}

// ---- sessions ----------------------------------------------------------------------------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function loadUser(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, email: row.email, role: row.role, role_label: row.role_label, branch_id: row.branch_id,
    branch_name: row.branch_name, permissions: JSON.parse(row.permissions) };
}
const USER_SQL = `SELECT u.id, u.name, u.email, u.branch_id, u.active, r.name role, r.label role_label, r.permissions, b.name branch_name
  FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN branches b ON b.id=u.branch_id`;

export function login(email, password, ip, portal, unitId) {
  if (!['admin', 'unit'].includes(portal)) throw new HttpError(400, 'portal must be "admin" or "unit"');
  const key = `${ip}|${String(email).toLowerCase()}`;
  if (lockState(key)) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
  const row = get(`${USER_SQL.replace('u.active,', 'u.active, u.password_hash,')} WHERE u.email = ?`, String(email));
  const passwordOk = verifyPassword(String(password), row?.password_hash ?? DUMMY) && row && row.active;
  // Separate logins: the admin portal only accepts admins; a unit portal only accepts users assigned to that exact unit.
  const portalOk = row && (portal === 'admin' ? row.role === 'admin' : row.role !== 'admin' && row.branch_id === Number(unitId));
  const ok = passwordOk && portalOk;
  if (!ok) {
    const a = attempts.get(key) ?? { n: 0, until: 0 };
    a.n++;
    if (a.n >= MAX_FAILS) { a.until = Date.now() + LOCK_MS; a.n = 0; }
    attempts.set(key, a);
    throw new HttpError(401, 'Invalid email or password');
  }
  attempts.delete(key);
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + config.sessionHours * 3600_000);
  run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)', sha(token), row.id, nowISO(), nowISO(expires));
  run('UPDATE users SET last_login_at=? WHERE id=?', nowISO(), row.id);
  const user = loadUser(row);
  logActivity(user, 'auth.login', { entity: 'user', entityId: row.id });
  return { token, user, expires };
}

export function userFromToken(token) {
  if (!token) return null;
  const row = get(`${USER_SQL} JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at > ? AND u.active=1`,
    sha(token), nowISO());
  return loadUser(row);
}
export function logout(token, user) {
  if (token) run('DELETE FROM sessions WHERE token_hash=?', sha(token));
  if (user) logActivity(user, 'auth.logout', { entity: 'user', entityId: user.id });
}
export const revokeUserSessions = (userId) => run('DELETE FROM sessions WHERE user_id=?', userId);
export const purgeExpiredSessions = () => run('DELETE FROM sessions WHERE expires_at <= ?', nowISO());
export const listRoles = () => all('SELECT id, name, label, permissions FROM roles ORDER BY id').map((r) => ({ ...r, permissions: JSON.parse(r.permissions) }));
