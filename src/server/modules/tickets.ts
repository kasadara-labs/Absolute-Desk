import type { Queryable } from '../db/pool.js';
import { type Actor, isAdmin, isAgent, isStaff } from '../lib/actor.js';
import { audit, type AuditContext } from '../lib/audit.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSetting } from '../lib/settings.js';
import { canWork, isParticipant, requireVisibleTicket, ticketVisibilitySql, type TicketAccessFields } from '../lib/ticket-access.js';
import {
  type Impact, type Priority, type TicketAction, type TicketStatus, type TicketType, type Urgency,
  PRIORITIES, TERMINAL_STATUSES, TICKET_STATUSES, TICKET_TYPES,
} from '../../shared/domain.js';
import { approvalRequirement, openApprovalCycle, supersedeOpenApproval } from './approvals.js';
import { addHistory } from './history.js';
import { notify, teamMemberIds } from './notify.js';
import { onPriorityChange, onStatusChange, recordFirstResponse, startSla } from './sla.js';

export interface TicketRow extends TicketAccessFields {
  number: string;
  ticket_type: TicketType;
  subject: string;
  description: string;
  category_id: string;
  subcategory_id: string | null;
  service_id: string | null;
  created_by: string;
  department_id: string | null;
  department_name: string | null;
  impact: Impact;
  urgency: Urgency;
  priority: Priority;
  priority_overridden: boolean;
  status: TicketStatus;
  approval_state: string;
  asset_id: string | null;
  tags: string[];
  resolution_summary: string | null;
  first_response_at: Date | null;
  resolved_at: Date | null;
  closed_at: Date | null;
  cancelled_at: Date | null;
  reopen_count: number;
  parent_ticket_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const ACTIVE_WORK: TicketStatus[] = ['assigned', 'in_progress', 'on_hold', 'awaiting_employee', 'reopened'];

export function derivePriority(matrix: Record<string, Record<string, Priority>>, impact: Impact, urgency: Urgency): Priority {
  const p = matrix[impact]?.[urgency];
  if (!p || !PRIORITIES.includes(p)) throw new AppError(500, 'config_error', 'Priority matrix is misconfigured.');
  return p;
}

/** Allocates the next human-readable number atomically (row lock on the per-year counter). */
export async function nextTicketNumber(db: Queryable, prefix: string, now: Date): Promise<string> {
  const year = now.getUTCFullYear();
  const { rows } = await db.query<{ last_value: number }>(
    `INSERT INTO ticket_sequences (prefix, year, last_value) VALUES ($1, $2, 1)
     ON CONFLICT (prefix, year) DO UPDATE SET last_value = ticket_sequences.last_value + 1
     RETURNING last_value`,
    [prefix, year],
  );
  return `${prefix}-${year}-${String(rows[0]!.last_value).padStart(5, '0')}`;
}

function checkVersion(t: { version: number }, expected: number | undefined): void {
  if (expected !== undefined && expected !== t.version) {
    throw conflict('This ticket was changed by someone else. Reload it and try again.', 'version_conflict');
  }
}

async function requireActiveUser(db: Queryable, userId: string, field: string): Promise<{ id: string; department_id: string | null; department_name: string | null }> {
  const { rows } = await db.query<{ id: string; is_active: boolean; department_id: string | null; department_name: string | null }>(
    `SELECT u.id, u.is_active, u.department_id, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`,
    [userId],
  );
  const u = rows[0];
  if (!u || !u.is_active) throw badRequest('The selected user is not an active user.', { [field]: 'Choose an active user.' });
  return u;
}

interface Classification {
  categoryId: string;
  subcategoryId: string | null;
  serviceId: string | null;
  teamId: string | null;
  type: TicketType;
  defaultImpact?: Impact;
  defaultUrgency?: Urgency;
}

async function resolveClassification(
  db: Queryable,
  input: { categoryId?: string | null; subcategoryId?: string | null; serviceId?: string | null; type?: TicketType },
): Promise<Classification> {
  let categoryId = input.categoryId ?? null;
  let subcategoryId = input.subcategoryId ?? null;
  let type = input.type;
  let serviceTeam: string | null = null;
  let defaultImpact: Impact | undefined;
  let defaultUrgency: Urgency | undefined;
  if (input.serviceId) {
    const { rows } = await db.query<{ category_id: string; subcategory_id: string | null; team_id: string | null; ticket_type: TicketType; default_impact: Impact; default_urgency: Urgency }>(
      'SELECT category_id, subcategory_id, team_id, ticket_type, default_impact, default_urgency FROM service_catalog WHERE id = $1 AND is_active',
      [input.serviceId],
    );
    const s = rows[0];
    if (!s) throw badRequest('The selected service is not available.', { serviceId: 'Choose an active service.' });
    categoryId = s.category_id;
    subcategoryId = s.subcategory_id;
    type = s.ticket_type;
    serviceTeam = s.team_id;
    defaultImpact = s.default_impact;
    defaultUrgency = s.default_urgency;
  }
  if (!categoryId) throw badRequest('A category is required.', { categoryId: 'Choose a category.' });
  if (!type || !TICKET_TYPES.includes(type)) throw badRequest('A ticket type is required.', { type: 'Choose a ticket type.' });
  const { rows: cats } = await db.query<{ id: string; parent_id: string | null; default_team_id: string | null; is_active: boolean }>(
    'SELECT id, parent_id, default_team_id, is_active FROM ticket_categories WHERE id = ANY($1::uuid[])',
    [[categoryId, subcategoryId].filter(Boolean)],
  );
  const cat = cats.find((c) => c.id === categoryId);
  if (!cat || cat.parent_id !== null || !cat.is_active) throw badRequest('The selected category is not available.', { categoryId: 'Choose an active category.' });
  let sub: (typeof cats)[number] | undefined;
  if (subcategoryId) {
    sub = cats.find((c) => c.id === subcategoryId);
    if (!sub || sub.parent_id !== categoryId || !sub.is_active) throw badRequest('The subcategory does not belong to the category.', { subcategoryId: 'Choose a subcategory of the selected category.' });
  }
  let teamId = serviceTeam ?? sub?.default_team_id ?? cat.default_team_id ?? null;
  if (teamId) {
    const { rows } = await db.query<{ is_active: boolean }>('SELECT is_active FROM support_teams WHERE id = $1', [teamId]);
    if (!rows[0]?.is_active) teamId = null;
  }
  if (!teamId) {
    const { rows } = await db.query<{ id: string }>('SELECT id FROM support_teams WHERE is_default AND is_active');
    teamId = rows[0]?.id ?? null;
  }
  return { categoryId, subcategoryId, serviceId: input.serviceId ?? null, teamId, type, defaultImpact, defaultUrgency };
}

export interface CreateTicketInput {
  type?: TicketType;
  subject: string;
  description: string;
  categoryId?: string | null;
  subcategoryId?: string | null;
  serviceId?: string | null;
  impact?: Impact;
  urgency?: Urgency;
  requesterId?: string | null;
  beneficiaryId?: string | null;
  isSensitive?: boolean;
  tags?: string[];
  assetId?: string | null;
  parentTicketId?: string | null;
}

export function normalizeTags(tags: string[] | undefined): string[] {
  const out = new Set<string>();
  for (const t of tags ?? []) {
    const v = t.trim().toLowerCase().replace(/\s+/g, '-');
    if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(v)) throw badRequest('Tags may contain letters, digits, dots, dashes and underscores (max 40 characters).', { tags: 'Fix the invalid tag.' });
    out.add(v);
  }
  if (out.size > 10) throw badRequest('A ticket can have at most 10 tags.', { tags: 'Remove some tags.' });
  return [...out];
}

async function checkAsset(db: Queryable, actor: Actor, assetId: string | null | undefined, ownerIds: string[]): Promise<string | null> {
  if (!assetId) return null;
  const { rows } = await db.query<{ assigned_user_id: string | null }>('SELECT assigned_user_id FROM assets WHERE id = $1', [assetId]);
  const a = rows[0];
  if (!a) throw badRequest('The asset was not found.', { assetId: 'Choose a valid asset.' });
  if (!isStaff(actor) && !(a.assigned_user_id && ownerIds.includes(a.assigned_user_id))) {
    throw badRequest('You can only reference assets assigned to the requester or beneficiary.', { assetId: 'Choose one of your assets.' });
  }
  return assetId;
}

export async function createTicket(db: Queryable, actor: Actor, ctx: AuditContext, input: CreateTicketInput, prefix: string, now: Date): Promise<TicketRow> {
  const subject = input.subject.trim();
  const description = input.description.trim();
  if (subject.length < 3) throw badRequest('Enter a subject of at least 3 characters.', { subject: 'Enter a subject of at least 3 characters.' });
  if (!description) throw badRequest('Enter a description.', { description: 'Describe the issue or request.' });

  let requesterId = actor.id;
  if (input.requesterId && input.requesterId !== actor.id) {
    if (!isStaff(actor)) throw forbidden('Only support staff can create tickets on behalf of other employees.');
    requesterId = input.requesterId;
  }
  const requester = await requireActiveUser(db, requesterId, 'requesterId');
  const beneficiaryId = input.beneficiaryId || requesterId;
  if (beneficiaryId !== requesterId) await requireActiveUser(db, beneficiaryId, 'beneficiaryId');

  const cls = await resolveClassification(db, input);
  const impact = input.impact ?? cls.defaultImpact ?? 'individual';
  const urgency = input.urgency ?? cls.defaultUrgency ?? 'medium';
  const matrix = await getSetting(db, 'priority_matrix');
  const priority = derivePriority(matrix, impact, urgency);
  const tags = normalizeTags(input.tags);
  const assetId = await checkAsset(db, actor, input.assetId, [requesterId, beneficiaryId]);
  const approval = await approvalRequirement(db, cls);
  const status: TicketStatus = approval.required ? 'pending_approval' : 'open';
  const number = await nextTicketNumber(db, prefix, now);

  const { rows } = await db.query<TicketRow>(
    `INSERT INTO tickets (number, ticket_type, subject, description, category_id, subcategory_id, service_id,
       requester_id, beneficiary_id, created_by, department_id, department_name, impact, urgency, priority,
       team_id, status, approval_state, is_sensitive, asset_id, tags, parent_ticket_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23)
     RETURNING *`,
    [number, cls.type, subject, description, cls.categoryId, cls.subcategoryId, cls.serviceId, requesterId, beneficiaryId, actor.id,
      requester.department_id, requester.department_name, impact, urgency, priority, cls.teamId, status,
      approval.required ? 'pending' : 'not_required', input.isSensitive === true, assetId, tags, input.parentTicketId ?? null, now],
  );
  const t = rows[0]!;
  await addHistory(db, t.id, actor.id, 'created', null, { status, priority, teamId: cls.teamId, onBehalfOf: requesterId !== actor.id ? requesterId : undefined });
  await audit(db, ctx, 'ticket.create', 'ticket', t.id, undefined, { number, status, priority, requesterId, beneficiaryId, teamId: cls.teamId });
  await notify(db, { userIds: [requesterId], ticket: t, kind: 'ticket_created', template: 'ticket_created', title: `${number}: ticket received`, dedupeKey: `created:${t.id}`, payload: { subject: '' }, exclude: null });
  if (approval.required) {
    await openApprovalCycle(db, t, approval.designatedApprover, actor.id);
  } else {
    await startSla(db, t, now);
    await notifyTeamOfNewTicket(db, t);
  }
  return t;
}

async function notifyTeamOfNewTicket(db: Queryable, t: TicketRow): Promise<void> {
  if (!t.team_id) return;
  const { rows } = await db.query<{ name: string }>('SELECT name FROM support_teams WHERE id = $1', [t.team_id]);
  await notify(db, {
    userIds: await teamMemberIds(db, t.team_id), ticket: t, kind: 'ticket_created_team', template: 'ticket_created_team',
    title: `${t.number}: new ${t.priority} ticket in ${rows[0]?.name ?? 'your queue'}`, dedupeKey: `queued:${t.id}:${t.team_id}`, payload: { teamName: rows[0]?.name ?? '' },
  });
}

/** Called when an approval decision opens the ticket. */
export { notifyTeamOfNewTicket };

// ---------------------------------------------------------------- listing

export interface ListQuery {
  scope?: 'mine' | 'assigned' | 'team' | 'unassigned' | 'reports' | 'all';
  q?: string;
  status?: string[];
  priority?: string[];
  type?: string[];
  categoryId?: string;
  teamId?: string;
  assigneeId?: string;
  requesterId?: string;
  departmentId?: string;
  approvalState?: string;
  sla?: 'breached' | 'at_risk' | 'on_track';
  tag?: string;
  createdFrom?: string;
  createdTo?: string;
  sort?: 'created_at' | 'updated_at' | 'priority' | 'number' | 'status' | 'subject';
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

const SORTS: Record<NonNullable<ListQuery['sort']>, string> = {
  created_at: 't.created_at',
  updated_at: 't.updated_at',
  priority: 't.priority',
  number: 't.number',
  status: 't.status',
  subject: 'lower(t.subject)',
};

export interface TicketListItem {
  id: string;
  number: string;
  subject: string;
  type: string;
  status: string;
  priority: string;
  approvalState: string;
  requesterName: string;
  beneficiaryName: string;
  assigneeName: string | null;
  teamName: string | null;
  categoryName: string;
  departmentName: string | null;
  tags: string[];
  isSensitive: boolean;
  createdAt: string;
  updatedAt: string;
  responseDueAt: string | null;
  resolutionDueAt: string | null;
  slaBreached: boolean;
}

/** Builds the scoped WHERE clause shared by lists, exports and reports. Scope is applied before any aggregation. */
export function buildTicketFilter(actor: Actor, q: ListQuery, params: unknown[]): string {
  const where: string[] = [ticketVisibilitySql(actor, 't', params)];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  switch (q.scope) {
    case 'mine':
      where.push(`(t.requester_id = ${p(actor.id)} OR t.beneficiary_id = $${params.length})`);
      break;
    case 'assigned':
      where.push(`t.assignee_id = ${p(actor.id)}`);
      break;
    case 'team':
      if (!isAdmin(actor)) where.push(actor.teamIds.length ? `t.team_id = ANY(${p(actor.teamIds)}::uuid[])` : 'FALSE');
      break;
    case 'unassigned':
      where.push(`t.assignee_id IS NULL AND t.status IN ('open', 'reopened')`);
      if (!isAdmin(actor)) where.push(actor.teamIds.length ? `t.team_id = ANY(${p(actor.teamIds)}::uuid[])` : 'FALSE');
      break;
    case 'reports':
      where.push(`NOT t.is_sensitive AND EXISTS (SELECT 1 FROM users ru WHERE ru.id IN (t.requester_id, t.beneficiary_id) AND ru.manager_id = ${p(actor.id)})`);
      break;
    default:
      break;
  }
  if (q.q?.trim()) {
    const term = q.q.trim().slice(0, 200);
    const like = p(`%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    const ts = p(term);
    where.push(`(t.search @@ websearch_to_tsquery('english', ${ts}) OR t.number ILIKE ${like} OR t.subject ILIKE ${like}
      OR EXISTS (SELECT 1 FROM users su WHERE su.id IN (t.requester_id, t.beneficiary_id, t.assignee_id) AND (su.display_name ILIKE ${like} OR su.email ILIKE ${like}))
      OR ${ts} = ANY(t.tags))`);
  }
  const inList = (col: string, vals: string[] | undefined, allowed: readonly string[]) => {
    const v = (vals ?? []).filter((x) => allowed.includes(x));
    if (v.length) where.push(`${col} = ANY(${p(v)}::text[])`);
  };
  inList('t.status', q.status, TICKET_STATUSES);
  inList('t.priority', q.priority, PRIORITIES);
  inList('t.ticket_type', q.type, TICKET_TYPES);
  const uuid = /^[0-9a-f-]{36}$/i;
  if (q.categoryId && uuid.test(q.categoryId)) where.push(`(t.category_id = ${p(q.categoryId)} OR t.subcategory_id = $${params.length})`);
  if (q.teamId && uuid.test(q.teamId)) where.push(`t.team_id = ${p(q.teamId)}`);
  if (q.assigneeId === 'none') where.push('t.assignee_id IS NULL');
  else if (q.assigneeId && uuid.test(q.assigneeId)) where.push(`t.assignee_id = ${p(q.assigneeId)}`);
  if (q.requesterId && uuid.test(q.requesterId)) where.push(`t.requester_id = ${p(q.requesterId)}`);
  if (q.departmentId && uuid.test(q.departmentId)) where.push(`t.department_id = ${p(q.departmentId)}`);
  if (q.approvalState && ['not_required', 'pending', 'approved', 'rejected'].includes(q.approvalState)) where.push(`t.approval_state = ${p(q.approvalState)}`);
  if (q.tag) where.push(`${p(q.tag.toLowerCase())} = ANY(t.tags)`);
  if (q.createdFrom && !Number.isNaN(Date.parse(q.createdFrom))) where.push(`t.created_at >= ${p(new Date(q.createdFrom))}`);
  if (q.createdTo && !Number.isNaN(Date.parse(q.createdTo))) where.push(`t.created_at < ${p(new Date(q.createdTo))}`);
  if (q.sla === 'breached') where.push('(s.response_breached_at IS NOT NULL OR s.resolution_breached_at IS NOT NULL)');
  if (q.sla === 'at_risk') where.push(`(s.response_breached_at IS NULL AND s.resolution_breached_at IS NULL AND (s.response_warned_at IS NOT NULL AND s.first_response_at IS NULL OR s.resolution_warned_at IS NOT NULL AND s.running_since IS NOT NULL))`);
  if (q.sla === 'on_track') where.push('(s.ticket_id IS NOT NULL AND s.response_breached_at IS NULL AND s.resolution_breached_at IS NULL)');
  return where.join(' AND ');
}

export async function listTickets(db: Queryable, actor: Actor, q: ListQuery) {
  const params: unknown[] = [];
  const where = buildTicketFilter(actor, q, params);
  const pageSize = Math.min(Math.max(q.pageSize ?? 25, 1), 100);
  const page = Math.max(q.page ?? 1, 1);
  const sortCol = SORTS[q.sort ?? 'created_at'] ?? SORTS.created_at;
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const from = `FROM tickets t LEFT JOIN ticket_sla s ON s.ticket_id = t.id`;
  const { rows: countRows } = await db.query<{ total: string }>(`SELECT count(*) AS total ${from} WHERE ${where}`, params);
  params.push(pageSize, (page - 1) * pageSize);
  const { rows } = await db.query(
    `SELECT t.id, t.number, t.subject, t.ticket_type, t.status, t.priority, t.approval_state, t.tags, t.is_sensitive,
            t.created_at, t.updated_at, t.department_name,
            rq.display_name AS requester_name, bf.display_name AS beneficiary_name, asg.display_name AS assignee_name,
            tm.name AS team_name, c.name AS category_name,
            s.response_due_at, s.first_response_at, s.resolution_due_at, s.response_breached_at, s.resolution_breached_at
     ${from}
     JOIN users rq ON rq.id = t.requester_id
     JOIN users bf ON bf.id = t.beneficiary_id
     LEFT JOIN users asg ON asg.id = t.assignee_id
     LEFT JOIN support_teams tm ON tm.id = t.team_id
     JOIN ticket_categories c ON c.id = t.category_id
     WHERE ${where}
     ORDER BY ${sortCol} ${dir}, t.id ${dir}
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const items: TicketListItem[] = rows.map((r) => ({
    id: r.id, number: r.number, subject: r.subject, type: r.ticket_type, status: r.status, priority: r.priority, approvalState: r.approval_state,
    requesterName: r.requester_name, beneficiaryName: r.beneficiary_name, assigneeName: r.assignee_name, teamName: r.team_name,
    categoryName: r.category_name, departmentName: r.department_name, tags: r.tags, isSensitive: r.is_sensitive,
    createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
    responseDueAt: r.first_response_at ? null : (r.response_due_at?.toISOString() ?? null),
    resolutionDueAt: r.resolution_due_at?.toISOString() ?? null,
    slaBreached: !!(r.response_breached_at || r.resolution_breached_at),
  }));
  return { items, total: Number(countRows[0]?.total ?? 0), page, pageSize };
}

// ---------------------------------------------------------------- detail

export async function allowedActions(db: Queryable, actor: Actor, t: TicketRow, now: Date): Promise<string[]> {
  const out: string[] = [];
  const staff = canWork(actor, t);
  const participant = isParticipant(actor, t);
  const s = t.status;
  if (staff) {
    if (['open', 'reopened', 'assigned'].includes(s) || (s === 'in_progress' && t.assignee_id !== actor.id)) {
      if (isAgent(actor) && t.assignee_id !== actor.id && ['open', 'reopened', 'assigned', 'in_progress'].includes(s)) out.push('claim');
    }
    if (!TERMINAL_STATUSES.includes(s) && s !== 'pending_approval' && s !== 'resolved') out.push('assign', 'transfer', 'priority');
    if (['assigned', 'reopened'].includes(s)) out.push('start');
    if (['assigned', 'in_progress'].includes(s)) out.push('hold', 'await_employee');
    if (['on_hold', 'awaiting_employee'].includes(s)) out.push('resume');
    if (ACTIVE_WORK.includes(s)) out.push('resolve');
    if (s === 'resolved') out.push('reopen');
    out.push('internal_note');
  }
  if (participant || staff) {
    if (!['resolved', ...TERMINAL_STATUSES].includes(s)) out.push('cancel');
  }
  if (participant) {
    if (s === 'resolved') out.push('accept', 'reopen');
    if (s === 'closed' && t.closed_at) {
      const wf = await getSetting(db, 'workflow');
      if (now.getTime() - t.closed_at.getTime() <= wf.reopenWindowDays * 86_400_000) out.push('reopen');
      else out.push('follow_up');
    }
    if (['resolved', 'closed'].includes(s)) out.push('feedback');
  }
  if (!TERMINAL_STATUSES.includes(s)) out.push('comment');
  if ((participant && ['pending_approval', 'open'].includes(s)) || (staff && !TERMINAL_STATUSES.includes(s))) out.push('edit');
  return [...new Set(out)];
}

export async function getTicketDetail(db: Queryable, actor: Actor, id: string, now: Date) {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id);
  const { rows } = await db.query(
    `SELECT rq.display_name AS requester_name, rq.email AS requester_email, bf.display_name AS beneficiary_name,
            asg.display_name AS assignee_name, tm.name AS team_name, c.name AS category_name, sc.name AS subcategory_name,
            sv.name AS service_name, a.tag AS asset_tag, a.asset_type AS asset_type, cb.display_name AS created_by_name,
            p.number AS parent_number
     FROM tickets t
     JOIN users rq ON rq.id = t.requester_id JOIN users bf ON bf.id = t.beneficiary_id JOIN users cb ON cb.id = t.created_by
     LEFT JOIN users asg ON asg.id = t.assignee_id LEFT JOIN support_teams tm ON tm.id = t.team_id
     JOIN ticket_categories c ON c.id = t.category_id LEFT JOIN ticket_categories sc ON sc.id = t.subcategory_id
     LEFT JOIN service_catalog sv ON sv.id = t.service_id LEFT JOIN assets a ON a.id = t.asset_id
     LEFT JOIN tickets p ON p.id = t.parent_ticket_id
     WHERE t.id = $1`,
    [t.id],
  );
  const n = rows[0];
  const { rows: slaRows } = await db.query('SELECT * FROM ticket_sla WHERE ticket_id = $1', [t.id]);
  const sla = slaRows[0];
  const { rows: apprRows } = await db.query(
    `SELECT a.id, a.cycle, a.state, a.approver_id, u.display_name AS approver_name, a.decided_at, a.comment, a.due_at, a.routing_reason, a.created_at
     FROM ticket_approvals a LEFT JOIN users u ON u.id = a.approver_id WHERE a.ticket_id = $1 ORDER BY a.created_at`,
    [t.id],
  );
  const { rows: fbRows } = await db.query('SELECT rating, comment, author_id, updated_at FROM ticket_feedback WHERE ticket_id = $1', [t.id]);
  const staff = canWork(actor, t);
  const canSeeAsset = staff || isParticipant(actor, t);
  return {
    id: t.id, number: t.number, type: t.ticket_type, subject: t.subject, description: t.description,
    status: t.status, approvalState: t.approval_state, impact: t.impact, urgency: t.urgency, priority: t.priority,
    priorityOverridden: t.priority_overridden, isSensitive: t.is_sensitive, tags: t.tags,
    categoryId: t.category_id, categoryName: n.category_name, subcategoryId: t.subcategory_id, subcategoryName: n.subcategory_name,
    serviceId: t.service_id, serviceName: n.service_name,
    requester: { id: t.requester_id, name: n.requester_name }, beneficiary: { id: t.beneficiary_id, name: n.beneficiary_name },
    createdBy: { id: t.created_by, name: n.created_by_name },
    assignee: t.assignee_id ? { id: t.assignee_id, name: n.assignee_name } : null,
    team: t.team_id ? { id: t.team_id, name: n.team_name } : null,
    departmentName: t.department_name,
    asset: t.asset_id && canSeeAsset ? { id: t.asset_id, tag: n.asset_tag, type: n.asset_type } : null,
    resolutionSummary: t.resolution_summary, firstResponseAt: t.first_response_at, resolvedAt: t.resolved_at,
    closedAt: t.closed_at, cancelledAt: t.cancelled_at, reopenCount: t.reopen_count,
    parentTicket: t.parent_ticket_id ? { id: t.parent_ticket_id, number: n.parent_number } : null,
    version: t.version, createdAt: t.created_at, updatedAt: t.updated_at,
    sla: sla
      ? {
          policyName: sla.policy_snapshot?.name ?? null, startedAt: sla.started_at,
          responseDueAt: sla.response_due_at, firstResponseAt: sla.first_response_at, responseBreachedAt: sla.response_breached_at,
          resolutionDueAt: sla.resolution_due_at, resolutionBreachedAt: sla.resolution_breached_at,
          resolutionConsumedMinutes: Number(sla.resolution_consumed_minutes), resolutionTargetMinutes: sla.resolution_target_minutes,
          paused: !sla.running_since && !sla.stopped_at, stopped: !!sla.stopped_at,
        }
      : null,
    approvals: apprRows.map((a) => ({
      id: a.id, cycle: a.cycle, state: a.state, approverName: a.approver_name, decidedAt: a.decided_at,
      comment: a.comment, dueAt: a.due_at, routingReason: staff || isAdmin(actor) ? a.routing_reason : null, createdAt: a.created_at,
      canDecide: a.state === 'pending' && a.approver_id === actor.id && !isParticipant(actor, t),
    })),
    feedback: fbRows[0] ? { rating: fbRows[0].rating, comment: fbRows[0].comment, updatedAt: fbRows[0].updated_at, isMine: fbRows[0].author_id === actor.id } : null,
    permissions: { canWork: staff, isParticipant: isParticipant(actor, t), actions: await allowedActions(db, actor, t, now) },
  };
}

export async function getTimeline(db: Queryable, actor: Actor, id: string) {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id);
  const internal = canWork(actor, t);
  const { rows: comments } = await db.query(
    `SELECT c.id, c.body, c.is_internal, c.created_at, c.author_id, u.display_name AS author_name
     FROM ticket_comments c JOIN users u ON u.id = c.author_id
     WHERE c.ticket_id = $1 AND ($2 OR NOT c.is_internal) ORDER BY c.created_at`,
    [t.id, internal],
  );
  const { rows: events } = await db.query(
    `SELECT h.id, h.event, h.from_value, h.to_value, h.reason, h.created_at, u.display_name AS actor_name
     FROM ticket_history h LEFT JOIN users u ON u.id = h.actor_id
     WHERE h.ticket_id = $1 AND ($2 OR NOT h.is_internal) ORDER BY h.id`,
    [t.id, internal],
  );
  const { rows: files } = await db.query(
    `SELECT a.id, a.file_name, a.content_type, a.size_bytes, a.created_at, a.comment_id, a.is_internal, u.display_name AS uploaded_by_name
     FROM ticket_attachments a JOIN users u ON u.id = a.uploaded_by
     WHERE a.ticket_id = $1 AND ($2 OR NOT a.is_internal) ORDER BY a.created_at`,
    [t.id, internal],
  );
  return {
    comments: comments.map((c) => ({ id: c.id, body: c.body, isInternal: c.is_internal, createdAt: c.created_at, author: { id: c.author_id, name: c.author_name } })),
    events: events.map((e) => ({ id: String(e.id), event: e.event, from: e.from_value, to: e.to_value, reason: e.reason, createdAt: e.created_at, actorName: e.actor_name ?? 'System' })),
    attachments: files.map((f) => ({ id: f.id, fileName: f.file_name, contentType: f.content_type, size: Number(f.size_bytes), createdAt: f.created_at, commentId: f.comment_id, isInternal: f.is_internal, uploadedBy: f.uploaded_by_name })),
  };
}

// ---------------------------------------------------------------- mutations

async function setStatus(db: Queryable, t: TicketRow, to: TicketStatus, now: Date, extra: Record<string, unknown> = {}): Promise<void> {
  const sets: string[] = ['status = $2', 'updated_at = $3', 'version = version + 1'];
  const params: unknown[] = [t.id, to, now];
  for (const [k, v] of Object.entries(extra)) {
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  await db.query(`UPDATE tickets SET ${sets.join(', ')} WHERE id = $1`, params);
  await onStatusChange(db, t.id, t.status, to, now);
}

export interface ActionInput {
  action: TicketAction;
  reason?: string | null;
  resolutionSummary?: string | null;
  version?: number;
}

export async function performAction(db: Queryable, actor: Actor, ctx: AuditContext, id: string, input: ActionInput, now: Date): Promise<void> {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id, { forUpdate: true });
  checkVersion(t, input.version);
  const staff = canWork(actor, t);
  const participant = isParticipant(actor, t);
  const reason = input.reason?.trim() || null;
  const needReason = (msg: string) => {
    if (!reason) throw badRequest(msg, { reason: msg });
  };
  const invalid = () => conflict(`This action is not available while the ticket is ${t.status.replace('_', ' ')}.`, 'invalid_transition');
  const wf = await getSetting(db, 'workflow');
  let to: TicketStatus;
  const extra: Record<string, unknown> = {};
  let notifyUsers: (string | null)[] = [];
  let template: string | null = null;

  switch (input.action) {
    case 'start':
      if (!staff) throw forbidden();
      if (!['assigned', 'reopened', 'open'].includes(t.status)) throw invalid();
      if (!t.assignee_id) {
        if (!isAgent(actor)) throw badRequest('Assign the ticket before starting work.');
        extra.assignee_id = actor.id;
      }
      to = 'in_progress';
      break;
    case 'hold':
      if (!staff) throw forbidden();
      if (!['assigned', 'in_progress'].includes(t.status)) throw invalid();
      needReason('Enter a reason for putting the ticket on hold.');
      to = 'on_hold';
      break;
    case 'await_employee':
      if (!staff) throw forbidden();
      if (!['assigned', 'in_progress'].includes(t.status)) throw invalid();
      needReason('Describe the information needed from the employee.');
      to = 'awaiting_employee';
      notifyUsers = [t.requester_id, t.beneficiary_id];
      template = 'awaiting_employee';
      break;
    case 'resume':
      if (!staff) throw forbidden();
      if (!['on_hold', 'awaiting_employee'].includes(t.status)) throw invalid();
      to = 'in_progress';
      break;
    case 'resolve': {
      if (!staff) throw forbidden();
      if (!ACTIVE_WORK.includes(t.status)) throw invalid();
      const summary = input.resolutionSummary?.trim();
      if (!summary) throw badRequest('A resolution summary is required.', { resolutionSummary: 'Describe how the issue was resolved.' });
      if (!t.assignee_id) {
        if (!isAgent(actor) && !isAdmin(actor)) throw forbidden();
        extra.assignee_id = actor.id;
      }
      extra.resolution_summary = summary.slice(0, 10000);
      extra.resolved_at = now;
      to = 'resolved';
      notifyUsers = [t.requester_id, t.beneficiary_id];
      template = 'ticket_resolved';
      break;
    }
    case 'accept':
      if (!participant && !isAdmin(actor)) throw forbidden();
      if (t.status !== 'resolved') throw invalid();
      extra.closed_at = now;
      to = 'closed';
      break;
    case 'reopen': {
      needReason('Explain why the resolution did not work.');
      if (t.status === 'resolved') {
        if (!participant && !staff) throw forbidden();
      } else if (t.status === 'closed') {
        if (!participant) throw forbidden();
        const closedAt = t.closed_at?.getTime() ?? 0;
        if (now.getTime() - closedAt > wf.reopenWindowDays * 86_400_000) {
          throw conflict('The reopen window has passed. Create a follow-up ticket instead.', 'reopen_window_expired');
        }
      } else {
        throw invalid();
      }
      extra.reopen_count = t.reopen_count + 1;
      extra.closed_at = null;
      to = 'reopened';
      notifyUsers = [t.assignee_id, ...(t.assignee_id ? [] : await teamMemberIds(db, t.team_id))];
      template = 'ticket_reopened';
      break;
    }
    case 'cancel':
      if (!participant && !staff) throw forbidden();
      if (['resolved', ...TERMINAL_STATUSES].includes(t.status)) throw invalid();
      needReason('Enter a reason for cancelling the ticket.');
      extra.cancelled_at = now;
      if (t.status === 'pending_approval') {
        extra.approval_state = 'not_required';
        await supersedeOpenApproval(db, t.id);
      }
      to = 'cancelled';
      notifyUsers = [t.assignee_id, t.requester_id];
      template = 'ticket_closed';
      break;
    default:
      throw badRequest('Unknown action.');
  }
  // Approval-gated requests cannot be worked before approval.
  if (t.approval_state === 'pending' && to !== 'cancelled') throw conflict('This request is awaiting approval.', 'approval_pending');
  if (input.action === 'resolve' && t.resolution_summary) {
    await addHistory(db, t.id, actor.id, 'previous_resolution', null, { summary: t.resolution_summary, resolvedAt: t.resolved_at });
  }
  await setStatus(db, t, to, now, extra);
  await addHistory(db, t.id, actor.id, `status_${input.action}`, { status: t.status }, { status: to, ...(extra.resolution_summary ? { resolutionSummary: extra.resolution_summary } : {}) }, reason);
  await audit(db, ctx, `ticket.${input.action}`, 'ticket', t.id, { status: t.status }, { status: to, reason });
  if (template) {
    await notify(db, {
      userIds: notifyUsers, ticket: t, kind: template, template, title: `${t.number}: ${template.replace(/_/g, ' ').replace('ticket ', '')}`,
      dedupeKey: `${template}:${t.id}:${t.version + 1}`, exclude: actor.id,
    });
  }
}

export async function assignTicket(db: Queryable, actor: Actor, ctx: AuditContext, id: string, assigneeId: string | null, version: number | undefined, now: Date): Promise<void> {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id, { forUpdate: true });
  checkVersion(t, version);
  const isClaim = assigneeId === actor.id;
  if (!canWork(actor, t) && !(isClaim && isAgent(actor) && t.team_id && actor.teamIds.includes(t.team_id))) throw forbidden();
  if (['pending_approval', 'resolved', ...TERMINAL_STATUSES].includes(t.status)) throw conflict('The ticket cannot be assigned in its current status.', 'invalid_transition');
  if (t.assignee_id === assigneeId) return;
  if (assigneeId) {
    const { rows } = await db.query<{ ok: boolean }>(
      `SELECT u.is_active AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role_code = 'agent')
              AND EXISTS (SELECT 1 FROM support_team_members m WHERE m.user_id = u.id AND m.team_id = $2) AS ok
       FROM users u WHERE u.id = $1`,
      [assigneeId, t.team_id],
    );
    if (!rows[0]?.ok) throw badRequest('The assignee must be an active agent in the ticket\'s support team.', { assigneeId: 'Choose an agent from the owning team.' });
  }
  let to: TicketStatus = t.status;
  if (assigneeId && ['open', 'reopened'].includes(t.status)) to = 'assigned';
  if (!assigneeId && ['assigned', 'in_progress'].includes(t.status)) to = 'open';
  // Atomic claim: the row lock plus version check prevents two agents from both claiming.
  await db.query(`UPDATE tickets SET assignee_id = $2, updated_at = $3, version = version + 1 WHERE id = $1`, [t.id, assigneeId, now]);
  if (to !== t.status) {
    await db.query(`UPDATE tickets SET status = $2 WHERE id = $1`, [t.id, to]);
    await onStatusChange(db, t.id, t.status, to, now);
  }
  await addHistory(db, t.id, actor.id, isClaim ? 'claimed' : 'assigned', { assigneeId: t.assignee_id, status: t.status }, { assigneeId, status: to });
  await audit(db, ctx, isClaim ? 'ticket.claim' : 'ticket.assign', 'ticket', t.id, { assigneeId: t.assignee_id }, { assigneeId });
  if (assigneeId && assigneeId !== actor.id) {
    await notify(db, { userIds: [assigneeId], ticket: t, kind: 'ticket_assigned', template: 'ticket_assigned', title: `${t.number}: assigned to you`, dedupeKey: `assigned:${t.id}:${t.version + 1}` });
  }
  if (t.assignee_id && t.assignee_id !== actor.id) {
    await notify(db, { userIds: [t.assignee_id], ticket: t, kind: 'ticket_unassigned', template: 'ticket_unassigned', title: `${t.number}: reassigned`, dedupeKey: `unassigned:${t.id}:${t.version + 1}` });
  }
}

export async function transferTicket(db: Queryable, actor: Actor, ctx: AuditContext, id: string, teamId: string, reason: string, version: number | undefined, now: Date): Promise<void> {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id, { forUpdate: true });
  checkVersion(t, version);
  if (!canWork(actor, t)) throw forbidden();
  if (['resolved', ...TERMINAL_STATUSES].includes(t.status)) throw conflict('The ticket cannot be transferred in its current status.', 'invalid_transition');
  if (!reason.trim()) throw badRequest('Enter a reason for the transfer.', { reason: 'Enter a reason for the transfer.' });
  const { rows } = await db.query<{ is_active: boolean; name: string }>('SELECT is_active, name FROM support_teams WHERE id = $1', [teamId]);
  if (!rows[0]?.is_active) throw badRequest('Choose an active support team.', { teamId: 'Choose an active support team.' });
  if (teamId === t.team_id) return;
  let assignee = t.assignee_id;
  if (assignee) {
    const { rows: m } = await db.query('SELECT 1 FROM support_team_members WHERE team_id = $1 AND user_id = $2', [teamId, assignee]);
    if (!m.length) assignee = null; // incompatible assignment is cleared
  }
  let to: TicketStatus = t.status;
  if (!assignee && ['assigned', 'in_progress'].includes(t.status)) to = 'open';
  await db.query(`UPDATE tickets SET team_id = $2, assignee_id = $3, status = $4, updated_at = $5, version = version + 1 WHERE id = $1`, [t.id, teamId, assignee, to, now]);
  if (to !== t.status) await onStatusChange(db, t.id, t.status, to, now);
  await addHistory(db, t.id, actor.id, 'transferred', { teamId: t.team_id, assigneeId: t.assignee_id }, { teamId, teamName: rows[0].name, assigneeId: assignee }, reason.trim());
  await audit(db, ctx, 'ticket.transfer', 'ticket', t.id, { teamId: t.team_id, assigneeId: t.assignee_id }, { teamId, assigneeId: assignee, reason });
  await notify(db, { userIds: await teamMemberIds(db, teamId), ticket: t, kind: 'ticket_created_team', template: 'ticket_created_team', title: `${t.number}: transferred to ${rows[0].name}`, dedupeKey: `queued:${t.id}:${teamId}:${t.version + 1}`, payload: { teamName: rows[0].name }, exclude: actor.id });
}

export async function overridePriority(db: Queryable, actor: Actor, ctx: AuditContext, id: string, priority: Priority, reason: string, version: number | undefined, now: Date): Promise<void> {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id, { forUpdate: true });
  checkVersion(t, version);
  if (!canWork(actor, t)) throw forbidden();
  if (!PRIORITIES.includes(priority)) throw badRequest('Invalid priority.');
  if (!reason.trim()) throw badRequest('A reason is required to override priority.', { reason: 'Enter a reason for the priority change.' });
  if (TERMINAL_STATUSES.includes(t.status)) throw conflict('Closed tickets cannot be reprioritized.', 'invalid_transition');
  if (priority === t.priority) return;
  await db.query(`UPDATE tickets SET priority = $2, priority_overridden = true, updated_at = $3, version = version + 1 WHERE id = $1`, [t.id, priority, now]);
  await onPriorityChange(db, { id: t.id, priority, service_id: t.service_id }, now);
  await addHistory(db, t.id, actor.id, 'priority_changed', { priority: t.priority }, { priority }, reason.trim());
  await audit(db, ctx, 'ticket.priority_override', 'ticket', t.id, { priority: t.priority }, { priority, reason });
}

export interface UpdateTicketInput {
  subject?: string;
  description?: string;
  type?: TicketType;
  categoryId?: string;
  subcategoryId?: string | null;
  impact?: Impact;
  urgency?: Urgency;
  beneficiaryId?: string;
  tags?: string[];
  isSensitive?: boolean;
  assetId?: string | null;
  version?: number;
}

/** Edits ticket data. Approval-relevant changes invalidate prior approval and start a new cycle. */
export async function updateTicket(db: Queryable, actor: Actor, ctx: AuditContext, id: string, input: UpdateTicketInput, now: Date): Promise<void> {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id, { forUpdate: true });
  checkVersion(t, input.version);
  const staff = canWork(actor, t);
  const participant = isParticipant(actor, t);
  if (TERMINAL_STATUSES.includes(t.status)) throw conflict('Closed tickets cannot be edited.', 'invalid_transition');
  if (!staff && !(participant && ['pending_approval', 'open'].includes(t.status))) throw forbidden('You can edit this ticket only before support work starts.');
  const changes: Record<string, unknown> = {};
  const before: Record<string, unknown> = {};
  const set = (col: string, value: unknown, prev: unknown) => {
    if (JSON.stringify(value) !== JSON.stringify(prev)) {
      changes[col] = value;
      before[col] = prev;
    }
  };
  if (input.subject !== undefined) {
    const s = input.subject.trim();
    if (s.length < 3) throw badRequest('Enter a subject of at least 3 characters.', { subject: 'Enter a subject of at least 3 characters.' });
    set('subject', s, t.subject);
  }
  if (input.description !== undefined) {
    if (!input.description.trim()) throw badRequest('Enter a description.', { description: 'Enter a description.' });
    set('description', input.description.trim(), t.description);
  }
  if (input.categoryId !== undefined || input.subcategoryId !== undefined || input.type !== undefined) {
    const cls = await resolveClassification(db, {
      categoryId: input.categoryId ?? t.category_id,
      subcategoryId: input.subcategoryId === undefined ? (input.categoryId && input.categoryId !== t.category_id ? null : t.subcategory_id) : input.subcategoryId,
      type: input.type ?? t.ticket_type,
    });
    set('category_id', cls.categoryId, t.category_id);
    set('subcategory_id', cls.subcategoryId, t.subcategory_id);
    set('ticket_type', cls.type, t.ticket_type);
  }
  if (input.beneficiaryId !== undefined) {
    if (!staff && input.beneficiaryId !== t.beneficiary_id && actor.id !== t.requester_id) throw forbidden();
    await requireActiveUser(db, input.beneficiaryId, 'beneficiaryId');
    set('beneficiary_id', input.beneficiaryId, t.beneficiary_id);
  }
  if (input.impact !== undefined || input.urgency !== undefined) {
    const impact = input.impact ?? t.impact;
    const urgency = input.urgency ?? t.urgency;
    set('impact', impact, t.impact);
    set('urgency', urgency, t.urgency);
    if (!t.priority_overridden) set('priority', derivePriority(await getSetting(db, 'priority_matrix'), impact, urgency), t.priority);
  }
  if (input.tags !== undefined) set('tags', normalizeTags(input.tags), t.tags);
  if (input.isSensitive !== undefined) {
    if (!staff && !participant) throw forbidden();
    set('is_sensitive', input.isSensitive, t.is_sensitive);
  }
  if (input.assetId !== undefined) set('asset_id', await checkAsset(db, actor, input.assetId, [t.requester_id, t.beneficiary_id]), t.asset_id);
  const cols = Object.keys(changes);
  if (!cols.length) return;
  const params: unknown[] = [t.id, now];
  const sets = cols.map((c) => {
    params.push(changes[c]);
    return `${c} = $${params.length}`;
  });
  await db.query(`UPDATE tickets SET ${sets.join(', ')}, updated_at = $2, version = version + 1 WHERE id = $1`, params);
  await addHistory(db, t.id, actor.id, 'updated', before, changes);
  await audit(db, ctx, 'ticket.update', 'ticket', t.id, before, changes);
  if (changes.priority) await onPriorityChange(db, { id: t.id, priority: changes.priority as Priority, service_id: t.service_id }, now);

  const materialChange = ['category_id', 'subcategory_id', 'ticket_type', 'beneficiary_id'].some((c) => c in changes);
  if (materialChange && ['pending', 'approved'].includes(t.approval_state) && !['resolved', 'closed'].includes(t.status)) {
    const req = await approvalRequirement(db, { serviceId: t.service_id, categoryId: (changes.category_id as string) ?? t.category_id, subcategoryId: (changes.subcategory_id as string | null | undefined) ?? t.subcategory_id });
    await supersedeOpenApproval(db, t.id);
    if (req.required) {
      if (t.status !== 'pending_approval') {
        // Work stops until re-approved; the SLA clock pauses for the approval wait.
        await db.query(`UPDATE tickets SET status = 'pending_approval', approval_state = 'pending', assignee_id = NULL WHERE id = $1`, [t.id]);
        await onStatusChange(db, t.id, t.status, 'pending_approval', now);
      } else {
        await db.query(`UPDATE tickets SET approval_state = 'pending' WHERE id = $1`, [t.id]);
      }
      await addHistory(db, t.id, actor.id, 'approval_invalidated', null, null, 'Approval-relevant details changed; a new approval is required.');
      const fresh = { ...t, beneficiary_id: (changes.beneficiary_id as string) ?? t.beneficiary_id };
      await openApprovalCycle(db, fresh, req.designatedApprover, actor.id);
    }
  }
}

export interface CommentInput {
  body: string;
  internal?: boolean;
  mentions?: string[];
}

export async function addComment(db: Queryable, actor: Actor, ctx: AuditContext, id: string, input: CommentInput, now: Date): Promise<{ id: string }> {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id, { forUpdate: true });
  const staff = canWork(actor, t);
  const body = input.body.trim();
  if (!body) throw badRequest('Enter a comment.', { body: 'Enter a comment.' });
  if (body.length > 20000) throw badRequest('Comments are limited to 20,000 characters.', { body: 'Shorten the comment.' });
  if (input.internal && !staff) throw forbidden('Only support staff can add internal notes.');
  if (TERMINAL_STATUSES.includes(t.status)) throw conflict('Comments cannot be added to closed tickets.', 'invalid_transition');
  const mentionIds = [...new Set(input.mentions ?? [])].filter((m) => /^[0-9a-f-]{36}$/i.test(m)).slice(0, 20);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ticket_comments (ticket_id, author_id, body, is_internal, mentions, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [t.id, actor.id, body, !!input.internal, mentionIds, now],
  );
  const commentId = rows[0]!.id;
  await db.query(`UPDATE tickets SET updated_at = $2 WHERE id = $1`, [t.id, now]);
  // First meaningful response: a public comment by support staff who is not the requester.
  if (!input.internal && staff && actor.id !== t.requester_id && !t.first_response_at) {
    await db.query('UPDATE tickets SET first_response_at = $2 WHERE id = $1 AND first_response_at IS NULL', [t.id, now]);
    await recordFirstResponse(db, t.id, now);
  }
  // An employee reply to "awaiting employee" hands the ticket back to support.
  if (!input.internal && isParticipant(actor, t) && t.status === 'awaiting_employee') {
    await setStatus(db, t, 'in_progress', now);
    await addHistory(db, t.id, actor.id, 'status_employee_replied', { status: t.status }, { status: 'in_progress' });
  }
  await audit(db, ctx, input.internal ? 'ticket.internal_note' : 'ticket.comment', 'ticket', t.id, undefined, { commentId });

  // Recipients: participants and assignee for public comments; staff only for internal notes.
  const recipients = new Set<string>();
  if (!input.internal) [t.requester_id, t.beneficiary_id].forEach((u) => recipients.add(u));
  if (t.assignee_id) recipients.add(t.assignee_id);
  // Mentions never grant access: only notify mentioned users who can already read this comment.
  for (const m of mentionIds) {
    const { loadActor } = await import('../lib/actor.js');
    const ma = await loadActor(db, m);
    if (!ma) continue;
    try {
      const vt = await requireVisibleTicket<TicketRow>(db, ma, t.id);
      if (!input.internal || canWork(ma, vt)) recipients.add(m);
    } catch {
      // not visible to the mentioned user: silently ignored
    }
  }
  await notify(db, { userIds: recipients, ticket: t, kind: 'ticket_comment', template: 'ticket_comment', title: `${t.number}: new ${input.internal ? 'internal note' : 'comment'}`, dedupeKey: `comment:${commentId}`, payload: { actorName: actor.displayName }, exclude: actor.id });
  return { id: commentId };
}

/** Creates a linked follow-up for a closed ticket outside the reopen window. */
export async function createFollowUp(db: Queryable, actor: Actor, ctx: AuditContext, id: string, description: string, prefix: string, now: Date): Promise<TicketRow> {
  const t = await requireVisibleTicket<TicketRow>(db, actor, id);
  if (t.status !== 'closed') throw conflict('Follow-up tickets can be created only for closed tickets.', 'invalid_transition');
  if (!isParticipant(actor, t) && !canWork(actor, t)) throw forbidden();
  const created = await createTicket(db, actor, ctx, {
    type: t.ticket_type, subject: `Follow-up: ${t.subject}`.slice(0, 200), description: description || `Follow-up to ${t.number}.`,
    categoryId: t.category_id, subcategoryId: t.subcategory_id, impact: t.impact, urgency: t.urgency,
    requesterId: isParticipant(actor, t) ? actor.id : t.requester_id, beneficiaryId: t.beneficiary_id, isSensitive: t.is_sensitive,
    parentTicketId: t.id, assetId: t.asset_id,
  }, prefix, now);
  await addHistory(db, t.id, actor.id, 'follow_up_created', null, { ticketId: created.id, number: created.number });
  return created;
}

/** Auto-closes resolved tickets after the configured period. */
export async function autoCloseResolved(db: Queryable, now: Date): Promise<number> {
  const wf = await getSetting(db, 'workflow');
  const { rows } = await db.query<TicketRow>(
    `UPDATE tickets SET status = 'closed', closed_at = $1, updated_at = $1, version = version + 1
     WHERE id IN (SELECT id FROM tickets WHERE status = 'resolved' AND resolved_at <= $1::timestamptz - make_interval(days => $2) ORDER BY resolved_at LIMIT 500 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [now, wf.autoCloseDays],
  );
  for (const t of rows) {
    await addHistory(db, t.id, null, 'status_auto_closed', { status: 'resolved' }, { status: 'closed' }, `Closed automatically after ${wf.autoCloseDays} days.`);
    await notify(db, { userIds: [t.requester_id, t.beneficiary_id], ticket: t, kind: 'ticket_closed', template: 'ticket_closed', title: `${t.number}: closed`, dedupeKey: `closed:${t.id}:${t.version}` });
  }
  return rows.length;
}

export function ensureFound<T>(v: T | undefined | null, what: string): T {
  if (!v) throw notFound(what);
  return v;
}
