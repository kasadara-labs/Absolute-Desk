import type { Queryable } from '../db/pool.js';
import { type Actor, isAdmin, isAgent, isManager } from './actor.js';
import { notFound } from './errors.js';

export interface TicketAccessFields {
  id: string;
  requester_id: string;
  beneficiary_id: string;
  team_id: string | null;
  assignee_id: string | null;
  is_sensitive: boolean;
}

/**
 * SQL predicate restricting tickets (alias) to those the actor may read.
 * Pushes parameters into params and returns the predicate text. Deny by default.
 */
export function ticketVisibilitySql(actor: Actor, alias: string, params: unknown[]): string {
  if (isAdmin(actor)) return 'TRUE';
  params.push(actor.id);
  const me = `$${params.length}`;
  const clauses = [`${alias}.requester_id = ${me}`, `${alias}.beneficiary_id = ${me}`];
  if (isAgent(actor)) {
    clauses.push(`${alias}.assignee_id = ${me}`);
    if (actor.teamIds.length) {
      params.push(actor.teamIds);
      clauses.push(`${alias}.team_id = ANY($${params.length}::uuid[])`);
    }
  }
  if (isManager(actor)) {
    clauses.push(`(NOT ${alias}.is_sensitive AND EXISTS (SELECT 1 FROM users ru WHERE ru.id IN (${alias}.requester_id, ${alias}.beneficiary_id) AND ru.manager_id = ${me}))`);
  }
  clauses.push(`EXISTS (SELECT 1 FROM ticket_approvals ta WHERE ta.ticket_id = ${alias}.id AND ta.approver_id = ${me})`);
  return `(${clauses.join(' OR ')})`;
}

export const isParticipant = (actor: Actor, t: Pick<TicketAccessFields, 'requester_id' | 'beneficiary_id'>) =>
  t.requester_id === actor.id || t.beneficiary_id === actor.id;

/** Support-staff authority over a ticket: admins, or agents in the owning team or assigned to it. */
export function canWork(actor: Actor, t: Pick<TicketAccessFields, 'team_id' | 'assignee_id'>): boolean {
  if (isAdmin(actor)) return true;
  if (!isAgent(actor)) return false;
  return t.assignee_id === actor.id || (t.team_id !== null && actor.teamIds.includes(t.team_id));
}

/** Loads a ticket the actor can see; returns 404 (not 403) for invisible tickets to avoid existence leaks. */
export async function requireVisibleTicket<T extends TicketAccessFields>(
  db: Queryable,
  actor: Actor,
  ticketId: string,
  opts: { forUpdate?: boolean } = {},
): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(ticketId)) throw notFound('Ticket');
  const params: unknown[] = [ticketId];
  const vis = ticketVisibilitySql(actor, 't', params);
  const { rows } = await db.query<T>(`SELECT t.* FROM tickets t WHERE t.id = $1 AND ${vis}${opts.forUpdate ? ' FOR UPDATE OF t' : ''}`, params);
  const t = rows[0];
  if (!t) throw notFound('Ticket');
  return t;
}
