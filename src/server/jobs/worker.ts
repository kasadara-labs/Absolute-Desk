import { PgBoss } from 'pg-boss';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { AppConfig } from '../config.js';
import { withTx } from '../db/pool.js';
import { remindOverdueApprovals } from '../modules/approvals.js';
import { dispatchOutbox, type MailSender } from '../modules/email.js';
import { cleanupOrphanFiles, type FileStore } from '../modules/files.js';
import { notify, teamMemberIds } from '../modules/notify.js';
import { scanSla } from '../modules/sla.js';
import { autoCloseResolved } from '../modules/tickets.js';
import { getSetting } from '../lib/settings.js';

export interface WorkerDeps {
  config: AppConfig;
  pool: pg.Pool;
  log: Logger;
  mail: MailSender | null;
  files: FileStore;
  brandFiles: FileStore;
  now?: () => Date;
}

/** SLA warnings/breaches become notifications in the same transaction as the state change. */
export async function runSlaScan(pool: pg.Pool, now: Date): Promise<number> {
  return withTx(pool, async (db) => {
    const events = await scanSla(db, now);
    for (const e of events) {
      const { rows } = await db.query<{ id: string; number: string; priority: string; team_id: string | null; assignee_id: string | null }>(
        'SELECT id, number, priority, team_id, assignee_id FROM tickets WHERE id = $1', [e.ticketId]);
      const t = rows[0];
      if (!t) continue;
      const recipients = e.event === 'breach'
        ? [t.assignee_id, ...(await teamMemberIds(db, t.team_id, true)), ...(t.assignee_id ? [] : await teamMemberIds(db, t.team_id))]
        : t.assignee_id ? [t.assignee_id] : await teamMemberIds(db, t.team_id);
      await db.query(`INSERT INTO ticket_history (ticket_id, event, to_value, is_internal) VALUES ($1, $2, $3, true)`, [t.id, `sla_${e.kind}_${e.event}`, JSON.stringify({ at: now.toISOString() })]);
      await notify(db, {
        userIds: recipients, ticket: t, kind: `sla_${e.event}`, template: e.event === 'breach' ? 'sla_breached' : 'sla_warning',
        title: `${t.number}: ${e.kind} SLA ${e.event === 'breach' ? 'breached' : 'approaching breach'}`,
        dedupeKey: `sla:${t.id}:${e.kind}:${e.event}`, payload: { slaKind: e.kind },
      });
    }
    return events.length;
  });
}

export async function runHousekeeping(pool: pg.Pool, now: Date): Promise<{ sessions: number; logins: number; notifications: number }> {
  const s = await pool.query(`DELETE FROM sessions WHERE expires_at < $1::timestamptz - interval '1 day' OR revoked_at < $1::timestamptz - interval '1 day'`, [now]);
  const l = await pool.query(`DELETE FROM login_transactions WHERE created_at < $1::timestamptz - interval '15 minutes'`, [now]);
  const retention = await getSetting(pool, 'retention');
  const n = await pool.query(`DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at < $1::timestamptz - make_interval(days => $2)`, [now, retention.notificationRetentionDays]);
  await pool.query(`DELETE FROM notification_outbox WHERE status IN ('sent', 'skipped') AND created_at < $1::timestamptz - interval '30 days'`, [now]);
  return { sessions: s.rowCount ?? 0, logins: l.rowCount ?? 0, notifications: n.rowCount ?? 0 };
}

const JOBS: Array<{ name: string; cron: string }> = [
  { name: 'sla-scan', cron: '* * * * *' },
  { name: 'outbox-dispatch', cron: '* * * * *' },
  { name: 'approval-reminders', cron: '*/15 * * * *' },
  { name: 'auto-close', cron: '*/15 * * * *' },
  { name: 'housekeeping', cron: '17 * * * *' },
  { name: 'attachment-cleanup', cron: '43 3 * * *' },
];

/** Starts durable scheduled jobs. Singleton queues ensure one run at a time across instances. */
export async function startWorker(deps: WorkerDeps): Promise<() => Promise<void>> {
  const now = deps.now ?? (() => new Date());
  const boss = new PgBoss({ connectionString: deps.config.migrationDatabaseUrl, schema: 'pgboss', application_name: 'absolute-desk-worker', max: 4 });
  boss.on('error', (err: Error) => deps.log.error({ err: { message: err.message } }, 'job system error'));
  await boss.start();
  const handlers: Record<string, () => Promise<unknown>> = {
    'sla-scan': () => runSlaScan(deps.pool, now()),
    'outbox-dispatch': () => dispatchOutbox(deps.pool, deps.config, deps.mail, now()),
    'approval-reminders': () => withTx(deps.pool, (db) => remindOverdueApprovals(db, now())),
    'auto-close': () => withTx(deps.pool, (db) => autoCloseResolved(db, now())),
    housekeeping: () => runHousekeeping(deps.pool, now()),
    'attachment-cleanup': () => cleanupOrphanFiles(deps.pool, deps.files, deps.brandFiles),
  };
  for (const job of JOBS) {
    await boss.createQueue(job.name, { policy: 'singleton', retryLimit: 2, retryDelay: 30, expireInSeconds: 600 });
    await boss.schedule(job.name, job.cron, null, { tz: 'UTC' });
    await boss.work(job.name, async () => {
      const started = Date.now();
      const result = await handlers[job.name]!();
      deps.log.debug({ job: job.name, ms: Date.now() - started, result }, 'job complete');
    });
  }
  deps.log.info({ jobs: JOBS.map((j) => j.name) }, 'background worker started');
  return async () => {
    await boss.stop({ graceful: true, timeout: 20_000 });
  };
}
