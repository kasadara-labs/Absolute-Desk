import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import { type AppContext, auditCtx, requireActor } from '../app.js';
import { type Actor, isAdmin, isAgent, isManager, isStaff } from '../lib/actor.js';
import { audit } from '../lib/audit.js';
import { toCsv } from '../lib/csv.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { ticketVisibilitySql } from '../lib/ticket-access.js';
import { contentDisposition } from '../modules/files.js';
import type { Queryable } from '../db/pool.js';

interface ReportResult {
  title: string;
  definition: string;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, string | number | null>>;
}

const REPORTS = ['summary', 'aging', 'sla', 'agents', 'categories', 'departments', 'approvals', 'resolution-time', 'satisfaction', 'reopened', 'assets'] as const;
type ReportName = (typeof REPORTS)[number];

/**
 * Report scope: the caller's visible tickets (own for employees; plus non-sensitive direct-report tickets
 * for managers; plus team tickets for agents; all for administrators). Scope is applied before aggregation.
 * Date filters apply to ticket creation time, [from, to).
 */
function scope(actor: Actor, from: Date, to: Date, params: unknown[]): string {
  const vis = ticketVisibilitySql(actor, 't', params);
  params.push(from, to);
  return `${vis} AND t.created_at >= $${params.length - 1} AND t.created_at < $${params.length}`;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);

async function runReport(db: Queryable, actor: Actor, name: ReportName, from: Date, to: Date): Promise<ReportResult> {
  const p: unknown[] = [];
  const w = scope(actor, from, to, p);
  const q = async (sql: string) => (await db.query(sql, p)).rows;
  switch (name) {
    case 'summary': {
      const rows = await q(`SELECT t.status, t.priority, count(*)::int AS n FROM tickets t WHERE ${w} GROUP BY 1, 2 ORDER BY 1, 2`);
      return { title: 'Ticket summary', definition: 'Tickets created in the period, by status and priority.', columns: [{ key: 'status', label: 'Status' }, { key: 'priority', label: 'Priority' }, { key: 'n', label: 'Tickets' }], rows };
    }
    case 'aging': {
      const rows = await q(`SELECT t.number, t.subject, t.status, t.priority, tm.name AS team, round(extract(epoch FROM (now() - t.created_at)) / 86400.0, 1) AS age_days
        FROM tickets t LEFT JOIN support_teams tm ON tm.id = t.team_id
        WHERE ${w} AND t.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected') ORDER BY t.created_at LIMIT 500`);
      return { title: 'Ticket aging', definition: 'Unresolved tickets created in the period, oldest first. Age is elapsed calendar days.', columns: [{ key: 'number', label: 'Ticket' }, { key: 'subject', label: 'Subject' }, { key: 'status', label: 'Status' }, { key: 'priority', label: 'Priority' }, { key: 'team', label: 'Team' }, { key: 'age_days', label: 'Age (days)' }], rows };
    }
    case 'sla': {
      const rows = await q(`SELECT t.priority,
          count(*) FILTER (WHERE s.first_response_at IS NOT NULL OR s.response_breached_at IS NOT NULL)::int AS response_measured,
          count(*) FILTER (WHERE s.first_response_at IS NOT NULL AND s.response_breached_at IS NULL)::int AS response_met,
          count(*) FILTER (WHERE t.status IN ('resolved', 'closed') OR s.resolution_breached_at IS NOT NULL)::int AS resolution_measured,
          count(*) FILTER (WHERE t.status IN ('resolved', 'closed') AND s.resolution_breached_at IS NULL)::int AS resolution_met
        FROM tickets t JOIN ticket_sla s ON s.ticket_id = t.id WHERE ${w} AND t.status NOT IN ('cancelled', 'rejected') GROUP BY 1 ORDER BY 1`);
      return {
        title: 'SLA compliance',
        definition: 'Business-time SLA outcomes. Denominator: tickets whose response or resolution outcome is known (responded, resolved or already breached). Cancelled and rejected tickets are excluded.',
        columns: [{ key: 'priority', label: 'Priority' }, { key: 'response_measured', label: 'Responses measured' }, { key: 'response_pct', label: 'Response met %' }, { key: 'resolution_measured', label: 'Resolutions measured' }, { key: 'resolution_pct', label: 'Resolution met %' }],
        rows: rows.map((r) => ({ ...r, response_pct: r.response_measured ? num((100 * r.response_met) / r.response_measured) : null, resolution_pct: r.resolution_measured ? num((100 * r.resolution_met) / r.resolution_measured) : null })),
      };
    }
    case 'agents': {
      if (!isStaff(actor)) throw forbidden('Agent reports are available to support staff.');
      const rows = await q(`SELECT u.display_name AS agent,
          count(*) FILTER (WHERE t.status IN ('assigned', 'in_progress', 'on_hold', 'awaiting_employee', 'reopened'))::int AS open_now,
          count(*) FILTER (WHERE t.status IN ('resolved', 'closed'))::int AS resolved,
          round(avg(extract(epoch FROM (t.resolved_at - t.created_at)) / 3600.0) FILTER (WHERE t.resolved_at IS NOT NULL)::numeric, 1) AS avg_resolution_hours,
          round(avg(f.rating)::numeric, 2) AS avg_rating
        FROM tickets t JOIN users u ON u.id = t.assignee_id LEFT JOIN ticket_feedback f ON f.ticket_id = t.id
        WHERE ${w} GROUP BY u.display_name ORDER BY open_now DESC, resolved DESC`);
      return { title: 'Agent workload and performance', definition: 'Tickets created in the period by current assignee. Resolution hours are elapsed time from creation.', columns: [{ key: 'agent', label: 'Agent' }, { key: 'open_now', label: 'Open now' }, { key: 'resolved', label: 'Resolved' }, { key: 'avg_resolution_hours', label: 'Avg resolution (h, elapsed)' }, { key: 'avg_rating', label: 'Avg rating' }], rows };
    }
    case 'categories': {
      const rows = await q(`SELECT c.name AS category, coalesce(sc.name, '-') AS subcategory, count(*)::int AS n,
          count(*) FILTER (WHERE t.reopen_count > 0)::int AS reopened FROM tickets t JOIN ticket_categories c ON c.id = t.category_id
          LEFT JOIN ticket_categories sc ON sc.id = t.subcategory_id WHERE ${w} GROUP BY 1, 2 ORDER BY n DESC LIMIT 200`);
      return { title: 'Category analysis', definition: 'Recurring issues: tickets created in the period by category and subcategory.', columns: [{ key: 'category', label: 'Category' }, { key: 'subcategory', label: 'Subcategory' }, { key: 'n', label: 'Tickets' }, { key: 'reopened', label: 'Reopened' }], rows };
    }
    case 'departments': {
      const rows = await q(`SELECT coalesce(t.department_name, 'Unassigned') AS department, count(*)::int AS n,
          count(*) FILTER (WHERE t.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected'))::int AS open
          FROM tickets t WHERE ${w} GROUP BY 1 ORDER BY n DESC`);
      return { title: 'Department analysis', definition: 'Tickets created in the period by the requester department at creation time.', columns: [{ key: 'department', label: 'Department' }, { key: 'n', label: 'Tickets' }, { key: 'open', label: 'Open' }], rows };
    }
    case 'approvals': {
      const rows = await q(`SELECT a.state, count(*)::int AS n, round(avg(extract(epoch FROM (a.decided_at - a.created_at)) / 3600.0)::numeric, 1) AS avg_decision_hours
          FROM ticket_approvals a JOIN tickets t ON t.id = a.ticket_id WHERE ${w} GROUP BY 1 ORDER BY 1`);
      return { title: 'Approval summary', definition: 'Approval records for tickets created in the period. Decision time is elapsed hours.', columns: [{ key: 'state', label: 'State' }, { key: 'n', label: 'Approvals' }, { key: 'avg_decision_hours', label: 'Avg decision (h)' }], rows };
    }
    case 'resolution-time': {
      const rows = await q(`SELECT t.priority, count(*)::int AS resolved,
          round(avg(extract(epoch FROM (t.first_response_at - coalesce(s.started_at, t.created_at))) / 3600.0)::numeric, 2) AS avg_response_hours,
          round(avg(extract(epoch FROM (t.resolved_at - coalesce(s.started_at, t.created_at))) / 3600.0)::numeric, 2) AS avg_resolution_hours,
          round(avg(s.resolution_consumed_minutes) / 60.0, 2) AS avg_resolution_business_hours
        FROM tickets t LEFT JOIN ticket_sla s ON s.ticket_id = t.id WHERE ${w} AND t.resolved_at IS NOT NULL GROUP BY 1 ORDER BY 1`);
      return { title: 'Response and resolution time', definition: 'Resolved tickets created in the period. Elapsed hours from SLA start (after approval); business hours exclude non-working time and pauses.', columns: [{ key: 'priority', label: 'Priority' }, { key: 'resolved', label: 'Resolved' }, { key: 'avg_response_hours', label: 'Avg first response (h, elapsed)' }, { key: 'avg_resolution_hours', label: 'Avg resolution (h, elapsed)' }, { key: 'avg_resolution_business_hours', label: 'Avg resolution (h, business)' }], rows };
    }
    case 'satisfaction': {
      const rows = await q(`SELECT f.rating, count(*)::int AS n FROM ticket_feedback f JOIN tickets t ON t.id = f.ticket_id WHERE ${w} GROUP BY 1 ORDER BY 1 DESC`);
      const total = rows.reduce((s, r) => s + r.n, 0);
      const avg = total ? rows.reduce((s, r) => s + r.rating * r.n, 0) / total : null;
      return { title: 'Employee satisfaction', definition: `Feedback on tickets created in the period. Responses: ${total}. Average rating: ${avg === null ? 'n/a' : avg.toFixed(2)} of 5.`, columns: [{ key: 'rating', label: 'Rating' }, { key: 'n', label: 'Responses' }], rows };
    }
    case 'reopened': {
      const rows = await q(`SELECT t.number, t.subject, t.reopen_count, t.status, asg.display_name AS assignee FROM tickets t LEFT JOIN users asg ON asg.id = t.assignee_id
          WHERE ${w} AND t.reopen_count > 0 ORDER BY t.reopen_count DESC, t.created_at DESC LIMIT 500`);
      return { title: 'Reopened tickets', definition: 'Tickets created in the period that were reopened at least once.', columns: [{ key: 'number', label: 'Ticket' }, { key: 'subject', label: 'Subject' }, { key: 'reopen_count', label: 'Reopens' }, { key: 'status', label: 'Status' }, { key: 'assignee', label: 'Assignee' }], rows };
    }
    case 'assets': {
      if (!isStaff(actor)) throw forbidden('Asset reports are available to support staff.');
      const rows = await q(`SELECT a.tag, a.asset_type, a.model, count(*)::int AS n FROM tickets t JOIN assets a ON a.id = t.asset_id WHERE ${w} GROUP BY 1, 2, 3 HAVING count(*) > 0 ORDER BY n DESC LIMIT 200`);
      return { title: 'Asset issues', definition: 'Tickets created in the period referencing each asset.', columns: [{ key: 'tag', label: 'Asset tag' }, { key: 'asset_type', label: 'Type' }, { key: 'model', label: 'Model' }, { key: 'n', label: 'Tickets' }], rows };
    }
  }
}

export async function registerReportRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { pool, now } = ctx;

  app.get('/api/v1/reports/:name', {
    schema: {
      tags: ['reports'],
      params: Type.Object({ name: Type.Union(REPORTS.map((r) => Type.Literal(r))) }),
      querystring: Type.Object({ from: Type.Optional(Type.String({ format: 'date' })), to: Type.Optional(Type.String({ format: 'date' })), format: Type.Optional(Type.Union([Type.Literal('json'), Type.Literal('csv')])) }),
    },
  }, async (req, reply) => {
    const actor = requireActor(req);
    const { from, to, format } = req.query as { from?: string; to?: string; format?: string };
    const toDate = to ? new Date(`${to}T00:00:00Z`) : new Date(now().getTime() + 86_400_000);
    const fromDate = from ? new Date(`${from}T00:00:00Z`) : new Date(toDate.getTime() - 30 * 86_400_000);
    if (to) toDate.setUTCDate(toDate.getUTCDate() + 1); // inclusive end date
    if (fromDate >= toDate) throw badRequest('The start date must be before the end date.');
    if (toDate.getTime() - fromDate.getTime() > 3 * 366 * 86_400_000) throw badRequest('Report ranges are limited to three years.');
    const name = (req.params as { name: ReportName }).name;
    const result = await runReport(pool, actor, name, fromDate, toDate);
    if (format === 'csv') {
      await audit(pool, auditCtx(req), 'report.export', 'report', name, undefined, { from: fromDate, to: toDate, rows: result.rows.length });
      reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', contentDisposition('attachment', `${name}-${fromDate.toISOString().slice(0, 10)}.csv`));
      return toCsv(result.columns.map((c) => c.label), result.rows.map((r) => result.columns.map((c) => r[c.key] ?? '')));
    }
    return { ...result, from: fromDate.toISOString(), to: toDate.toISOString() };
  });

  app.get('/api/v1/dashboard', { schema: { tags: ['reports'], summary: 'Role-aware dashboard figures' } }, async (req) => {
    const actor = requireActor(req);
    const me = actor.id;
    const mine = (await pool.query(
      `SELECT count(*) FILTER (WHERE status IN ('open', 'assigned', 'reopened'))::int AS open,
              count(*) FILTER (WHERE status IN ('in_progress', 'on_hold'))::int AS in_progress,
              count(*) FILTER (WHERE status = 'awaiting_employee')::int AS awaiting_me,
              count(*) FILTER (WHERE status = 'pending_approval')::int AS pending_approval,
              count(*) FILTER (WHERE status = 'resolved')::int AS resolved
       FROM tickets WHERE requester_id = $1 OR beneficiary_id = $1`, [me])).rows[0];
    const out: Record<string, unknown> = { employee: mine };
    if (isManager(actor) || isAdmin(actor)) {
      out.manager = (await pool.query(
        `SELECT (SELECT count(*) FROM ticket_approvals WHERE approver_id = $1 AND state = 'pending')::int AS pending_approvals,
                (SELECT count(*) FROM ticket_approvals WHERE approver_id = $1 AND state = 'pending' AND due_at < now())::int AS overdue_approvals,
                (SELECT count(*) FROM tickets t WHERE NOT t.is_sensitive AND t.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected')
                   AND EXISTS (SELECT 1 FROM users u WHERE u.id IN (t.requester_id, t.beneficiary_id) AND u.manager_id = $1))::int AS reports_open,
                (SELECT count(*) FROM ticket_approvals WHERE decided_by = $1 AND decided_at > now() - interval '30 days')::int AS recent_decisions`, [me])).rows[0];
    }
    if (isAgent(actor) || isAdmin(actor)) {
      const params: unknown[] = [];
      const teamFilter = isAdmin(actor) ? 'TRUE' : actor.teamIds.length ? (params.push(actor.teamIds), `t.team_id = ANY($${params.length}::uuid[])`) : 'FALSE';
      params.push(me);
      const meP = `$${params.length}`;
      out.agent = (await pool.query(
        `SELECT count(*) FILTER (WHERE ${teamFilter} AND t.assignee_id IS NULL AND t.status IN ('open', 'reopened'))::int AS unassigned,
                count(*) FILTER (WHERE t.assignee_id = ${meP} AND t.status IN ('assigned', 'in_progress', 'on_hold', 'awaiting_employee', 'reopened'))::int AS assigned_to_me,
                count(*) FILTER (WHERE (${teamFilter} OR t.assignee_id = ${meP}) AND t.status = 'in_progress')::int AS in_progress,
                count(*) FILTER (WHERE (${teamFilter} OR t.assignee_id = ${meP}) AND t.status = 'awaiting_employee')::int AS awaiting_employee,
                count(*) FILTER (WHERE (${teamFilter} OR t.assignee_id = ${meP}) AND t.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected') AND (s.response_breached_at IS NOT NULL OR s.resolution_breached_at IS NOT NULL))::int AS sla_breached,
                count(*) FILTER (WHERE (${teamFilter} OR t.assignee_id = ${meP}) AND t.resolved_at >= date_trunc('day', now()))::int AS resolved_today
         FROM tickets t LEFT JOIN ticket_sla s ON s.ticket_id = t.id`, params)).rows[0];
      out.categories = (await pool.query(
        `SELECT c.name, count(*)::int AS n FROM tickets t JOIN ticket_categories c ON c.id = t.category_id
         WHERE (${teamFilter} OR t.assignee_id = ${meP}) AND t.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected') GROUP BY c.name ORDER BY n DESC LIMIT 8`, params)).rows;
    }
    if (isAdmin(actor)) {
      out.admin = (await pool.query(
        `SELECT (SELECT count(*) FROM tickets WHERE status NOT IN ('resolved', 'closed', 'cancelled', 'rejected'))::int AS open_total,
                (SELECT count(*) FROM tickets WHERE created_at > now() - interval '30 days')::int AS created_30d,
                (SELECT round(avg(rating)::numeric, 2) FROM ticket_feedback WHERE created_at > now() - interval '90 days') AS satisfaction_90d,
                (SELECT count(*) FROM ticket_approvals WHERE state = 'needs_approver')::int AS approvals_needing_approver,
                (SELECT count(*) FROM notification_outbox WHERE status = 'failed')::int AS failed_emails,
                (SELECT count(*) FROM users WHERE is_active)::int AS active_users`)).rows[0];
      out.byPriority = (await pool.query(`SELECT priority, count(*)::int AS n FROM tickets WHERE status NOT IN ('resolved', 'closed', 'cancelled', 'rejected') GROUP BY 1 ORDER BY 1`)).rows;
    }
    return out;
  });
}
