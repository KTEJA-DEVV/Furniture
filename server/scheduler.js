import { config } from './config.js';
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
export function runScheduledJobs(now = new Date()) {
  const today = localDay(now);
  const done = [];
  for (let i = 7; i >= 1; i--) {
    const d = addDays(today, -i);
    if (!snapshotExists(d) && hasTransactions(d)) { generateDailyReports(d); done.push(`report ${d}`); }
  }
  if (localTime(now) >= config.reportTime && !snapshotExists(today)) {
    generateDailyReports(today);
    done.push(`report ${today}`);
    for (const t of pendingReceipts()) {
      notify({ type: 'pending_receipt', title: `Transfer ${t.ref} awaiting receipt`, body: `Dispatched stock has not been confirmed by ${branchName(t.to_branch_id)}`,
        link: `#/transfers?id=${t.id}`, branchId: t.to_branch_id, dedupeKey: `pending_receipt:${t.id}:${today}` });
    }
    try { createBackup(); done.push('backup'); } catch (e) { console.error('Backup failed:', e.message); }
  }
  purgeExpiredSessions();
  return done;
}

export function startScheduler() {
  const tick = () => {
    try {
      const done = runScheduledJobs();
      if (done.length) console.log(`[scheduler] ${done.join(', ')}`);
    } catch (e) { console.error('[scheduler] failed:', e); }
  };
  tick();
  return setInterval(tick, 60_000).unref();
}
