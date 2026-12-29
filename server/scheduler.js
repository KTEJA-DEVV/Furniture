import { config } from './config.js';
import { isPg, run } from './db.js';
import { localDay, localTime, addDays, notify, branchName } from './services/common.js';
import { generateDailyReports, snapshotExists, hasTransactions } from './services/reports.js';
import { pendingReceipts } from './services/transfers.js';
import { createBackup } from './services/admin.js';
import { purgeExpiredSessions } from './auth.js';

/**
 * Runs once a minute:
 *  - after REPORT_TIME, generates the report snapshot for today (all branches + each branch)
 *  - on start-up / next tick, back-fills any missed day in the last 7 days that had activity
 *  - after REPORT_TIME, takes a database backup (once per day) and reminds about unreceived transfers
 */
export async function runScheduledJobs(now = new Date(), { force = false } = {}) {
  const today = localDay(now);
  const done = [];
  for (let i = 7; i >= 1; i--) {
    const d = addDays(today, -i);
    if (!await snapshotExists(d) && await hasTransactions(d)) { await generateDailyReports(d); done.push(`report ${d}`); }
  }
  if ((force || localTime(now) >= config.reportTime) && !await snapshotExists(today)) {
    await generateDailyReports(today);
    done.push(`report ${today}`);
    for (const t of await pendingReceipts()) {
      await notify({ type: 'pending_receipt', title: `Transfer ${t.ref} awaiting receipt`, body: `Dispatched stock has not been confirmed by ${await branchName(t.to_branch_id)}`,
        link: `#/transfers?id=${t.id}`, branchId: t.to_branch_id, dedupeKey: `pending_receipt:${t.id}:${today}` });
    }
    if (!isPg) { // PostgreSQL backups are the provider's job
      try { await createBackup(); done.push('backup'); } catch (e) { console.error('Backup failed:', e.message); }
    }
  }
  await purgeExpiredSessions();
  await run('DELETE FROM idempotency_keys WHERE created_at < ?', new Date(now.getTime() - 7 * 86400000).toISOString());
  return done;
}

export function startScheduler() {
  const tick = async () => {
    try {
      const done = await runScheduledJobs();
      if (done.length) console.log(`[scheduler] ${done.join(', ')}`);
    } catch (e) { console.error('[scheduler] failed:', e); }
  };
  tick();
  return setInterval(tick, 60_000).unref();
}
