import type { Queryable } from '../db/pool.js';

export interface TicketRef {
  id: string;
  number: string;
  priority: string;
  team_id?: string | null;
}

export interface NotifyInput {
  userIds: Iterable<string | null | undefined>;
  ticket: TicketRef;
  kind: string;
  template: string;
  title: string;
  /** Stable per logical event: retries and duplicate scheduling collapse onto one notification. */
  dedupeKey: string;
  payload?: Record<string, string>;
  exclude?: string | null;
}

/**
 * Records in-app notifications and email intents in the caller's transaction (outbox pattern).
 * Content is deliberately minimal: ticket number and event, never descriptions or comment text.
 */
export async function notify(db: Queryable, input: NotifyInput): Promise<number> {
  const users = [...new Set([...input.userIds].filter((u): u is string => !!u && u !== input.exclude))];
  if (!users.length) return 0;
  const link = `/tickets/${input.ticket.id}`;
  const payload = { ticketNumber: input.ticket.number, priority: input.ticket.priority, link, ...input.payload };
  await db.query(
    `INSERT INTO notifications (user_id, ticket_id, kind, title, link, dedupe_key)
     SELECT u, $2, $3, $4, $5, $6 FROM unnest($1::uuid[]) AS u
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    [users, input.ticket.id, input.kind, input.title.slice(0, 300), link, input.dedupeKey],
  );
  await db.query(
    `INSERT INTO notification_outbox (user_id, template_code, payload, dedupe_key)
     SELECT u.id, $2, $3, $4 || ':' || u.id FROM users u
     WHERE u.id = ANY($1::uuid[]) AND u.is_active AND u.email IS NOT NULL
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [users, input.template, JSON.stringify(payload), input.dedupeKey],
  );
  return users.length;
}

export async function teamMemberIds(db: Queryable, teamId: string | null | undefined, leadsOnly = false): Promise<string[]> {
  if (!teamId) return [];
  const { rows } = await db.query<{ user_id: string }>(
    `SELECT m.user_id FROM support_team_members m JOIN users u ON u.id = m.user_id
     JOIN user_roles r ON r.user_id = u.id AND r.role_code = 'agent'
     WHERE m.team_id = $1 AND u.is_active ${leadsOnly ? 'AND m.is_lead' : ''}`,
    [teamId],
  );
  return rows.map((r) => r.user_id);
}
