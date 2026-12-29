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
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
// Stored in the database (not memory) so the limit holds across serverless instances and restarts.
async function isLocked(key) {
  const r = await get('SELECT locked_until FROM login_attempts WHERE key=?', key);
  return !!r && Number(r.locked_until) > Date.now();
}
async function recordFailure(key) {
  await run(`INSERT INTO login_attempts (key, fails, locked_until) VALUES (?,1,0) ON CONFLICT(key) DO UPDATE SET fails = login_attempts.fails + 1`, key);
  const r = await get('SELECT fails FROM login_attempts WHERE key=?', key);
  if (r.fails >= MAX_FAILS) await run('UPDATE login_attempts SET fails=0, locked_until=? WHERE key=?', Date.now() + LOCK_MS, key);
}

// ---- sessions ----------------------------------------------------------------------------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function loadUser(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, email: row.email, role: row.role, role_label: row.role_label, branch_id: row.branch_id,
    branch_name: row.branch_name, permissions: JSON.parse(row.permissions) };
}
const USER_SQL = `SELECT u.id, u.name, u.email, u.branch_id, u.active, r.name AS role, r.label AS role_label, r.permissions, b.name branch_name
  FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN branches b ON b.id=u.branch_id`;

export async function login(email, password, ip, portal, unitId) {
  if (!['admin', 'unit'].includes(portal)) throw new HttpError(400, 'portal must be "admin" or "unit"');
  const key = `${ip}|${String(email).toLowerCase()}`;
  if (await isLocked(key)) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
  const row = await get(`${USER_SQL.replace('u.active,', 'u.active, u.password_hash,')} WHERE u.email = ?`, String(email).toLowerCase());
  const passwordOk = verifyPassword(String(password), row?.password_hash ?? DUMMY) && row && row.active;
  // Separate logins: the admin portal only accepts admins; a unit portal only accepts users assigned to that exact unit.
  const portalOk = row && (portal === 'admin' ? row.role === 'admin' : row.role !== 'admin' && row.branch_id === Number(unitId));
  const ok = passwordOk && portalOk;
  if (!ok) {
    await recordFailure(key);
    throw new HttpError(401, 'Invalid email or password');
  }
  await run('DELETE FROM login_attempts WHERE key=?', key);
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + config.sessionHours * 3600_000);
  await run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)', sha(token), row.id, nowISO(), nowISO(expires));
  await run('UPDATE users SET last_login_at=? WHERE id=?', nowISO(), row.id);
  const user = loadUser(row);
  await logActivity(user, 'auth.login', { entity: 'user', entityId: row.id });
  return { token, user, expires };
}

export async function userFromToken(token) {
  if (!token) return null;
  const row = await get(`${USER_SQL} JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at > ? AND u.active=1`,
    sha(token), nowISO());
  return loadUser(row);
}
export async function logout(token, user) {
  if (token) await run('DELETE FROM sessions WHERE token_hash=?', sha(token));
  if (user) await logActivity(user, 'auth.logout', { entity: 'user', entityId: user.id });
}
export const revokeUserSessions = async (userId) => await run('DELETE FROM sessions WHERE user_id=?', userId);
export const purgeExpiredSessions = async () => await run('DELETE FROM sessions WHERE expires_at <= ?', nowISO());
export const listRoles = async () => (await all('SELECT id, name, label, permissions FROM roles ORDER BY id')).map((r) => ({ ...r, permissions: JSON.parse(r.permissions) }));
