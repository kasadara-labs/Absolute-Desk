import type { Queryable } from '../db/pool.js';
import { type Actor, isAdmin } from '../lib/actor.js';
import { audit, type AuditContext } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSetting } from '../lib/settings.js';
import { notify, teamMemberIds } from './notify.js';
import { onStatusChange, startSla } from './sla.js';
import { addHistory } from './history.js';

export interface ApprovalRequirementInput {
  serviceId: string | null;
  categoryId: string;
  subcategoryId: string | null;
}

/** Approval is required when the service item, category or subcategory says so. Returns the designated approver if any. */
export async function approvalRequirement(db: Queryable, input: ApprovalRequirementInput): Promise<{ required: boolean; designatedApprover: string | null }> {
  const { rows } = await db.query<{ requires_approval: boolean; approver_id: string | null; src: string }>(
    `SELECT requires_approval, approver_id, 'service' AS src FROM service_catalog WHERE id = $1
     UNION ALL SELECT requires_approval, approver_id, 'sub' FROM ticket_categories WHERE id = $3
     UNION ALL SELECT requires_approval, approver_id, 'cat' FROM ticket_categories WHERE id = $2`,
    [input.serviceId, input.categoryId, input.subcategoryId],
  );
  const service = rows.find((r) => r.src === 'service');
  // A service item's explicit setting wins; otherwise any category level requiring approval applies.
  const required = service ? service.requires_approval : rows.some((r) => r.requires_approval);
  const designatedApprover = rows.find((r) => r.approver_id)?.approver_id ?? null;
  return { required, designatedApprover };
}

interface RouteResult {
  approverId: string | null;
  reason: string | null;
}

/** Chooses the approver: designated approver, else the beneficiary's manager. Never the requester or beneficiary. */
export async function routeApproval(
  db: Queryable,
  ticket: { requester_id: string; beneficiary_id: string },
  designatedApprover: string | null,
): Promise<RouteResult> {
  let candidate = designatedApprover;
  let source = 'designated_approver';
  if (!candidate) {
    const { rows } = await db.query<{ manager_id: string | null }>('SELECT manager_id FROM users WHERE id = $1', [ticket.beneficiary_id]);
    candidate = rows[0]?.manager_id ?? null;
    source = 'reporting_manager';
    if (!candidate) return { approverId: null, reason: 'Beneficiary has no reporting manager configured.' };
  }
  if (candidate === ticket.requester_id || candidate === ticket.beneficiary_id) {
    return { approverId: null, reason: `The ${source.replace('_', ' ')} is the requester or beneficiary; self-approval is not allowed.` };
  }
  const { rows } = await db.query<{ is_active: boolean }>('SELECT is_active FROM users WHERE id = $1', [candidate]);
  if (!rows[0]?.is_active) return { approverId: null, reason: `The ${source.replace('_', ' ')} is inactive.` };
  return { approverId: candidate, reason: null };
}

export async function adminIds(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ user_id: string }>(
    `SELECT r.user_id FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role_code = 'admin' AND u.is_active`,
  );
  return rows.map((r) => r.user_id);
}

/** Opens a new approval cycle for a ticket (caller holds the ticket row lock). */
export async function openApprovalCycle(
  db: Queryable,
  ticket: { id: string; number: string; priority: string; requester_id: string; beneficiary_id: string },
  designatedApprover: string | null,
  actorId: string | null,
): Promise<void> {
  const { rows: cyc } = await db.query<{ next: number }>('SELECT coalesce(max(cycle), 0) + 1 AS next FROM ticket_approvals WHERE ticket_id = $1', [ticket.id]);
  const cycle = cyc[0]?.next ?? 1;
  const route = await routeApproval(db, ticket, designatedApprover);
  const wf = await getSetting(db, 'workflow');
  await db.query(
    `INSERT INTO ticket_approvals (ticket_id, cycle, approver_id, state, routing_reason, due_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))`,
    [ticket.id, cycle, route.approverId, route.approverId ? 'pending' : 'needs_approver', route.reason, wf.approvalDueHours],
  );
  await addHistory(db, ticket.id, actorId, 'approval_requested', null, { cycle, approverId: route.approverId, needsApprover: !route.approverId }, route.reason);
  if (route.approverId) {
    await notify(db, { userIds: [route.approverId], ticket, kind: 'approval_requested', template: 'approval_requested', title: `${ticket.number}: approval requested`, dedupeKey: `approval:${ticket.id}:${cycle}:${route.approverId}` });
  } else {
    await notify(db, { userIds: await adminIds(db), ticket, kind: 'approval_needs_approver', template: 'approval_requested', title: `${ticket.number}: approver must be assigned`, dedupeKey: `approval-admin:${ticket.id}:${cycle}` });
  }
}

/** Supersedes any open approval (material change) without altering decided records. */
export async function supersedeOpenApproval(db: Queryable, ticketId: string): Promise<void> {
  await db.query(`UPDATE ticket_approvals SET state = 'superseded' WHERE ticket_id = $1 AND state IN ('pending', 'needs_approver')`, [ticketId]);
}

interface ApprovalRow {
  id: string;
  ticket_id: string;
  cycle: number;
  approver_id: string | null;
  state: string;
}

interface LockedTicket {
  id: string;
  number: string;
  priority: string;
  status: string;
  requester_id: string;
  beneficiary_id: string;
  team_id: string | null;
  service_id: string | null;
}

async function lockApproval(db: Queryable, approvalId: string): Promise<{ a: ApprovalRow; t: LockedTicket }> {
  if (!/^[0-9a-f-]{36}$/i.test(approvalId)) throw notFound('Approval');
  const { rows: ar } = await db.query<ApprovalRow>('SELECT id, ticket_id, cycle, approver_id, state FROM ticket_approvals WHERE id = $1', [approvalId]);
  const a0 = ar[0];
  if (!a0) throw notFound('Approval');
  // Lock order: ticket first, then approval, to avoid deadlocks with ticket mutations.
  const { rows: tr } = await db.query<LockedTicket>(
    'SELECT id, number, priority, status, requester_id, beneficiary_id, team_id, service_id FROM tickets WHERE id = $1 FOR UPDATE',
    [a0.ticket_id],
  );
  const { rows: ar2 } = await db.query<ApprovalRow>('SELECT id, ticket_id, cycle, approver_id, state FROM ticket_approvals WHERE id = $1 FOR UPDATE', [approvalId]);
  const t = tr[0];
  const a = ar2[0];
  if (!t || !a) throw notFound('Approval');
  return { a, t };
}

export async function decideApproval(
  db: Queryable,
  actor: Actor,
  ctx: AuditContext,
  approvalId: string,
  decision: 'approve' | 'reject',
  comment: string | null,
  now: Date,
): Promise<void> {
  const { a, t } = await lockApproval(db, approvalId);
  // Only the assigned approver decides; administrators get no bypass.
  if (a.approver_id !== actor.id) throw notFound('Approval');
  if (actor.id === t.requester_id || actor.id === t.beneficiary_id) throw forbidden('You cannot approve your own request.');
  if (a.state !== 'pending') throw conflict('This approval has already been decided or is no longer active.', 'approval_not_pending');
  if (t.status !== 'pending_approval') throw conflict('The ticket is no longer awaiting approval.', 'approval_not_pending');
  const trimmed = comment?.trim() || null;
  if (decision === 'reject' && !trimmed) throw badRequest('A reason is required to reject a request.', { comment: 'Enter a reason for the rejection.' });

  await db.query(`UPDATE ticket_approvals SET state = $2, decided_by = $3, decided_at = $4, comment = $5 WHERE id = $1`, [
    a.id, decision === 'approve' ? 'approved' : 'rejected', actor.id, now, trimmed,
  ]);
  const newStatus = decision === 'approve' ? 'open' : 'rejected';
  await db.query(
    `UPDATE tickets SET status = $2, approval_state = $3, updated_at = $4, version = version + 1 WHERE id = $1`,
    [t.id, newStatus, decision === 'approve' ? 'approved' : 'rejected', now],
  );
  await addHistory(db, t.id, actor.id, decision === 'approve' ? 'approval_approved' : 'approval_rejected', { status: t.status }, { status: newStatus, cycle: a.cycle }, trimmed);
  await audit(db, ctx, `approval.${decision}`, 'ticket', t.id, { status: t.status }, { status: newStatus, approvalId: a.id });
  if (decision === 'approve') {
    const { rows: existing } = await db.query('SELECT 1 FROM ticket_sla WHERE ticket_id = $1', [t.id]);
    if (existing.length) await onStatusChange(db, t.id, 'pending_approval', 'open', now);
    else await startSla(db, t, now);
  }
  const decisionWord = decision === 'approve' ? 'approved' : 'rejected';
  await notify(db, {
    userIds: [t.requester_id, t.beneficiary_id, ...(decision === 'approve' ? await teamMemberIds(db, t.team_id) : [])],
    ticket: t, kind: 'approval_decided', template: 'approval_decided', title: `${t.number}: request ${decisionWord}`,
    dedupeKey: `approval-decided:${a.id}`, payload: { decision: decisionWord }, exclude: actor.id,
  });
}

export async function reassignApproval(db: Queryable, actor: Actor, ctx: AuditContext, approvalId: string, approverId: string, reason: string): Promise<void> {
  if (!isAdmin(actor)) throw forbidden();
  if (!reason.trim()) throw badRequest('A reason is required.', { reason: 'Enter a reason for the reassignment.' });
  const { a, t } = await lockApproval(db, approvalId);
  if (!['pending', 'needs_approver'].includes(a.state)) throw conflict('Only open approvals can be reassigned.', 'approval_not_pending');
  if (approverId === t.requester_id || approverId === t.beneficiary_id) throw badRequest('The approver cannot be the requester or beneficiary.', { approverId: 'Choose a different approver.' });
  const { rows } = await db.query<{ is_active: boolean }>('SELECT is_active FROM users WHERE id = $1', [approverId]);
  if (!rows[0]?.is_active) throw badRequest('The approver must be an active user.', { approverId: 'Choose an active user.' });
  const wf = await getSetting(db, 'workflow');
  await db.query(`UPDATE ticket_approvals SET state = 'reassigned' WHERE id = $1`, [a.id]);
  await db.query(
    `INSERT INTO ticket_approvals (ticket_id, cycle, approver_id, state, routing_reason, due_at)
     VALUES ($1, $2, $3, 'pending', $4, now() + make_interval(hours => $5))`,
    [t.id, a.cycle, approverId, `Reassigned by administrator: ${reason.trim()}`, wf.approvalDueHours],
  );
  await addHistory(db, t.id, actor.id, 'approval_reassigned', { approverId: a.approver_id }, { approverId }, reason.trim());
  await audit(db, ctx, 'approval.reassign', 'ticket', t.id, { approverId: a.approver_id, state: a.state }, { approverId });
  await notify(db, { userIds: [approverId], ticket: t, kind: 'approval_requested', template: 'approval_requested', title: `${t.number}: approval requested`, dedupeKey: `approval:${t.id}:${a.cycle}:${approverId}:${Date.now()}` });
}

/** Reminds approvers of overdue approvals at most once per reminder interval. */
export async function remindOverdueApprovals(db: Queryable, now: Date): Promise<number> {
  const wf = await getSetting(db, 'workflow');
  const { rows } = await db.query<{ id: string; approver_id: string; ticket_id: string; number: string; priority: string }>(
    `UPDATE ticket_approvals a SET last_reminded_at = $1
     FROM tickets t
     WHERE t.id = a.ticket_id AND a.state = 'pending' AND a.due_at <= $1
       AND (a.last_reminded_at IS NULL OR a.last_reminded_at <= $1::timestamptz - make_interval(hours => $2))
     RETURNING a.id, a.approver_id, a.ticket_id, t.number, t.priority`,
    [now, wf.approvalReminderHours],
  );
  for (const r of rows) {
    await notify(db, {
      userIds: [r.approver_id], ticket: { id: r.ticket_id, number: r.number, priority: r.priority }, kind: 'approval_overdue',
      template: 'approval_overdue', title: `${r.number}: approval overdue`, dedupeKey: `approval-overdue:${r.id}:${now.toISOString().slice(0, 13)}`,
    });
  }
  return rows.length;
}
