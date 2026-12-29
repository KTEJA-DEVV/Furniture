import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no dependencies). Real environment variables win.
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const abs = (p) => (path.isAbsolute(p) || p === ':memory:' ? p : path.join(ROOT, p));

export const config = {
  port: Number(process.env.PORT || 3000),
  isProd: process.env.NODE_ENV === 'production',
  onVercel: !!process.env.VERCEL,
  databaseUrl: process.env.DATABASE_URL || process.env.POSTGRES_URL || '',
  pgPoolMax: Number(process.env.PG_POOL_MAX || 3),
  cronSecret: process.env.CRON_SECRET || '',
  trustProxy: process.env.TRUST_PROXY ? process.env.TRUST_PROXY === 'true' : !!process.env.VERCEL,
  adminEmail: process.env.ADMIN_EMAIL || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : !!process.env.VERCEL,
  sessionHours: Number(process.env.SESSION_HOURS || 12),
  dbPath: abs(process.env.DB_PATH || 'data/inventory.db'),
  backupDir: abs(process.env.BACKUP_DIR || 'data/backups'),
  backupKeep: Number(process.env.BACKUP_KEEP || 14),
  uploadDir: abs(process.env.UPLOAD_DIR || 'data/uploads'),
  tz: process.env.BUSINESS_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
  reportTime: process.env.REPORT_TIME || '21:00',
  publicDir: path.join(ROOT, 'public'),
};
