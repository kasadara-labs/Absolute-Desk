import type { Queryable } from '../db/pool.js';
import { addBusinessMinutes, businessMinutesBetween, type BusinessCalendar } from '../lib/business-time.js';
import { getSetting } from '../lib/settings.js';

interface CalendarSnapshot {
  calendarId: string;
  timezone: string;
  workDays: number[];
  startMinute: number;
  endMinute: number;
}

interface SlaRow {
  ticket_id: string;
  policy_snapshot: { pauseStatuses: string[]; name: string };
  calendar_snapshot: CalendarSnapshot;
  started_at: Date;
  response_target_minutes: number;
  response_due_at: Date;
  first_response_at: Date | null;
  response_warned_at: Date | null;
  response_breached_at: Date | null;
  resolution_target_minutes: number;
  resolution_consumed_minutes: string;
  running_since: Date | null;
  resolution_due_at: Date | null;
  resolution_warned_at: Date | null;
  resolution_breached_at: Date | null;
  stopped_at: Date | null;
}

const STOP_STATUSES = new Set(['resolved', 'closed', 'cancelled', 'rejected']);

async function calendarFor(db: Queryable, snap: CalendarSnapshot): Promise<BusinessCalendar> {
  // Working hours are snapshotted at SLA start; holidays are read live so newly declared holidays apply.
  const { rows } = await db.query<{ d: string }>(
    `SELECT to_char(holiday_date, 'YYYY-MM-DD') AS d FROM holidays WHERE calendar_id = $1`,
    [snap.calendarId],
  );
  return { timezone: snap.timezone, workDays: snap.workDays, startMinute: snap.startMinute, endMinute: snap.endMinute, holidays: new Set(rows.map((r) => r.d)) };
}

async function warnPercent(db: Queryable): Promise<number> {
  return (await getSetting(db, 'workflow')).slaWarningPercent / 100;
}

async function policyFor(db: Queryable, priority: string, serviceId: string | null) {
  const { rows } = await db.query<{
    id: string; name: string; response_minutes: number; resolution_minutes: number; pause_statuses: string[];
    calendar_id: string; timezone: string; work_days: number[]; start_minute: number; end_minute: number;
  }>(
    `SELECT p.id, p.name, p.response_minutes, p.resolution_minutes, p.pause_statuses,
            c.id AS calendar_id, c.timezone, c.work_days, c.start_minute, c.end_minute
     FROM sla_policies p JOIN business_calendars c ON c.id = p.calendar_id
     WHERE p.is_active AND (
       p.id = (SELECT sla_policy_id FROM service_catalog WHERE id = $2)
       OR (p.is_default AND p.priority = $1))
     ORDER BY (p.id = (SELECT sla_policy_id FROM service_catalog WHERE id = $2)) DESC NULLS LAST
     LIMIT 1`,
    [priority, serviceId],
  );
  return rows[0] ?? null;
}

/** Starts SLA tracking when a ticket first becomes workable (Open). Idempotent. */
export async function startSla(db: Queryable, ticket: { id: string; priority: string; service_id: string | null }, now: Date): Promise<void> {
  const p = await policyFor(db, ticket.priority, ticket.service_id);
  if (!p) return;
  const snap: CalendarSnapshot = { calendarId: p.calendar_id, timezone: p.timezone, workDays: p.work_days.map(Number), startMinute: p.start_minute, endMinute: p.end_minute };
  const cal = await calendarFor(db, snap);
  const w = await warnPercent(db);
  await db.query(
    `INSERT INTO ticket_sla (ticket_id, policy_id, policy_snapshot, calendar_snapshot, priority, started_at,
       response_target_minutes, response_due_at, response_warn_at, resolution_target_minutes,
       running_since, resolution_due_at, resolution_warn_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $6, $11, $12)
     ON CONFLICT (ticket_id) DO NOTHING`,
    [
      ticket.id, p.id,
      JSON.stringify({ name: p.name, responseMinutes: p.response_minutes, resolutionMinutes: p.resolution_minutes, pauseStatuses: p.pause_statuses }),
      JSON.stringify(snap), ticket.priority, now, p.response_minutes,
      addBusinessMinutes(now, p.response_minutes, cal), addBusinessMinutes(now, p.response_minutes * w, cal),
      p.resolution_minutes, addBusinessMinutes(now, p.resolution_minutes, cal), addBusinessMinutes(now, p.resolution_minutes * w, cal),
    ],
  );
}

async function loadSla(db: Queryable, ticketId: string): Promise<SlaRow | null> {
  const { rows } = await db.query<SlaRow>('SELECT * FROM ticket_sla WHERE ticket_id = $1 FOR UPDATE', [ticketId]);
  return rows[0] ?? null;
}

async function resumeClock(db: Queryable, s: SlaRow, cal: BusinessCalendar, now: Date, w: number): Promise<void> {
  const consumed = Number(s.resolution_consumed_minutes);
  const remaining = Math.max(0, s.resolution_target_minutes - consumed);
  const warnRemaining = Math.max(0, s.resolution_target_minutes * w - consumed);
  await db.query(
    `UPDATE ticket_sla SET running_since = $2, stopped_at = NULL, resolution_due_at = $3, resolution_warn_at = $4, updated_at = now() WHERE ticket_id = $1`,
    [s.ticket_id, now, addBusinessMinutes(now, remaining, cal), addBusinessMinutes(now, warnRemaining, cal)],
  );
  await db.query(`UPDATE ticket_sla_segments SET ended_at = $2 WHERE ticket_id = $1 AND ended_at IS NULL`, [s.ticket_id, now]);
}

async function haltClock(db: Queryable, s: SlaRow, cal: BusinessCalendar, now: Date, kind: 'paused' | 'stopped', reason: string): Promise<void> {
  const consumed = Number(s.resolution_consumed_minutes) + (s.running_since ? businessMinutesBetween(s.running_since, now, cal) : 0);
  const breachAt = s.running_since && s.resolution_due_at && !s.resolution_breached_at && now > s.resolution_due_at ? s.resolution_due_at : s.resolution_breached_at;
  await db.query(
    `UPDATE ticket_sla SET resolution_consumed_minutes = $2, running_since = NULL, resolution_due_at = NULL,
       resolution_warn_at = NULL, resolution_breached_at = $3, stopped_at = CASE WHEN $4 = 'stopped' THEN $5::timestamptz ELSE NULL END,
       updated_at = now() WHERE ticket_id = $1`,
    [s.ticket_id, consumed.toFixed(3), breachAt, kind, now],
  );
  await db.query(`UPDATE ticket_sla_segments SET ended_at = $2 WHERE ticket_id = $1 AND ended_at IS NULL`, [s.ticket_id, now]);
  await db.query(`INSERT INTO ticket_sla_segments (ticket_id, kind, reason, started_at) VALUES ($1, $2, $3, $4)`, [s.ticket_id, kind, reason, now]);
}

/** Applies pause/resume/stop/reopen semantics for a status change. */
export async function onStatusChange(db: Queryable, ticketId: string, from: string, to: string, now: Date): Promise<void> {
  const s = await loadSla(db, ticketId);
  if (!s) return;
  const cal = await calendarFor(db, s.calendar_snapshot);
  const pause = new Set(s.policy_snapshot.pauseStatuses ?? []);
  if (STOP_STATUSES.has(to)) {
    if (!s.stopped_at) await haltClock(db, s, cal, now, 'stopped', to);
    return;
  }
  if (pause.has(to) || to === 'pending_approval') {
    if (s.running_since) await haltClock(db, s, cal, now, 'paused', to);
    return;
  }
  if (!s.running_since && (s.stopped_at || pause.has(from) || ['resolved', 'closed', 'pending_approval'].includes(from))) {
    await resumeClock(db, s, cal, now, await warnPercent(db));
  }
}

export async function recordFirstResponse(db: Queryable, ticketId: string, at: Date): Promise<void> {
  await db.query(
    `UPDATE ticket_sla SET first_response_at = $2,
       response_breached_at = CASE WHEN response_breached_at IS NULL AND $2 > response_due_at THEN response_due_at ELSE response_breached_at END,
       updated_at = now()
     WHERE ticket_id = $1 AND first_response_at IS NULL`,
    [ticketId, at],
  );
}

/** Recalculates targets after a priority change. Consumed time and earlier breaches are retained. */
export async function onPriorityChange(db: Queryable, ticket: { id: string; priority: string; service_id: string | null }, now: Date): Promise<void> {
  const s = await loadSla(db, ticket.id);
  if (!s) return;
  const p = await policyFor(db, ticket.priority, ticket.service_id);
  if (!p) return;
  const cal = await calendarFor(db, s.calendar_snapshot);
  const w = await warnPercent(db);
  const consumed = Number(s.resolution_consumed_minutes);
  const responseDue = s.first_response_at ? s.response_due_at : addBusinessMinutes(s.started_at, p.response_minutes, cal);
  const responseWarn = s.first_response_at ? null : addBusinessMinutes(s.started_at, p.response_minutes * w, cal);
  let resDue: Date | null = null;
  let resWarn: Date | null = null;
  if (s.running_since) {
    resDue = addBusinessMinutes(s.running_since, Math.max(0, p.resolution_minutes - consumed), cal);
    resWarn = addBusinessMinutes(s.running_since, Math.max(0, p.resolution_minutes * w - consumed), cal);
  }
  await db.query(
    `UPDATE ticket_sla SET priority = $2, policy_id = $3, response_target_minutes = $4, response_due_at = $5,
       response_warn_at = coalesce($6, response_warn_at), resolution_target_minutes = $7,
       resolution_due_at = CASE WHEN running_since IS NULL THEN resolution_due_at ELSE $8 END,
       resolution_warn_at = CASE WHEN running_since IS NULL THEN resolution_warn_at ELSE $9 END,
       policy_snapshot = policy_snapshot || $10::jsonb, updated_at = now()
     WHERE ticket_id = $1`,
    [ticket.id, ticket.priority, p.id, p.response_minutes, responseDue, responseWarn, p.resolution_minutes, resDue, resWarn,
      JSON.stringify({ name: p.name, responseMinutes: p.response_minutes, resolutionMinutes: p.resolution_minutes, recalculatedAt: now.toISOString() })],
  );
}

export interface SlaEvent {
  ticketId: string;
  kind: 'response' | 'resolution';
  event: 'warning' | 'breach';
}

/** Marks due warnings and breaches; each transition happens once (guarded UPDATE ... RETURNING). */
export async function scanSla(db: Queryable, now: Date): Promise<SlaEvent[]> {
  const events: SlaEvent[] = [];
  const q = async (sql: string, kind: SlaEvent['kind'], event: SlaEvent['event']) => {
    const { rows } = await db.query<{ ticket_id: string }>(sql, [now]);
    for (const r of rows) events.push({ ticketId: r.ticket_id, kind, event });
  };
  await q(`UPDATE ticket_sla SET response_breached_at = response_due_at, updated_at = now()
           WHERE first_response_at IS NULL AND response_breached_at IS NULL AND stopped_at IS NULL AND response_due_at <= $1 RETURNING ticket_id`, 'response', 'breach');
  await q(`UPDATE ticket_sla SET response_warned_at = $1, updated_at = now()
           WHERE first_response_at IS NULL AND response_warned_at IS NULL AND response_breached_at IS NULL AND stopped_at IS NULL AND response_warn_at <= $1 RETURNING ticket_id`, 'response', 'warning');
  await q(`UPDATE ticket_sla SET resolution_breached_at = resolution_due_at, updated_at = now()
           WHERE running_since IS NOT NULL AND resolution_breached_at IS NULL AND resolution_due_at <= $1 RETURNING ticket_id`, 'resolution', 'breach');
  await q(`UPDATE ticket_sla SET resolution_warned_at = $1, updated_at = now()
           WHERE running_since IS NOT NULL AND resolution_warned_at IS NULL AND resolution_breached_at IS NULL AND resolution_warn_at <= $1 RETURNING ticket_id`, 'resolution', 'warning');
  return events;
}
