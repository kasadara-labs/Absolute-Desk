import type { Queryable } from '../db/pool.js';

/** Appends a ticket timeline event. Internal events are hidden from non-staff readers. */
export async function addHistory(
  db: Queryable,
  ticketId: string,
  actorId: string | null,
  event: string,
  from: unknown,
  to: unknown,
  reason?: string | null,
  isInternal = false,
): Promise<void> {
  await db.query(
    `INSERT INTO ticket_history (ticket_id, actor_id, event, from_value, to_value, reason, is_internal)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [ticketId, actorId, event, from == null ? null : JSON.stringify(from), to == null ? null : JSON.stringify(to), reason ?? null, isInternal],
  );
}
