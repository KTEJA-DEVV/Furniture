import { get, run, tx } from './db.js';
import { hashPassword, validatePassword } from './auth.js';
import { nowISO } from './services/common.js';

const UNITS = [['U1', 'Unit 1'], ['U2', 'Unit 2'], ['U3', 'Unit 3'], ['U4', 'Unit 4'], ['U5', 'Unit 5']];

/**
 * First-run setup for production: when the database has no users, create the five units and one admin
 * from ADMIN_EMAIL / ADMIN_PASSWORD. Does nothing once any user exists, so it is safe on every start.
 */
export async function ensureBootstrap({ email, password }) {
  if ((await get('SELECT COUNT(*) c FROM users')).c > 0) return false;
  if (!email || !password) return false;
  validatePassword(password);
  await tx(async () => {
    for (const [code, name] of UNITS) {
      await run('INSERT INTO branches (code,name,active,created_at) VALUES (?,?,1,?) ON CONFLICT DO NOTHING', code, name, nowISO());
    }
    await run('INSERT INTO users (name,email,password_hash,role_id,branch_id,active,created_at) VALUES (?,?,?,1,NULL,1,?)',
      'Owner', email.toLowerCase(), hashPassword(password), nowISO());
  });
  return true;
}
