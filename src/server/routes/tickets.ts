import { createReadStream } from 'node:fs';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import { type AppContext, auditCtx, requireActor } from '../app.js';
import { withTx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { toCsv } from '../lib/csv.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSetting } from '../lib/settings.js';
import { canWork, isParticipant, requireVisibleTicket } from '../lib/ticket-access.js';
import { decideApproval } from '../modules/approvals.js';
import { contentDisposition, detectContentType, INLINE_SAFE_TYPES, safeFileName } from '../modules/files.js';
import {
  addComment, assignTicket, buildTicketFilter, createFollowUp, createTicket, getTicketDetail, getTimeline, listTickets,
  overridePriority, performAction, transferTicket, updateTicket, type ListQuery, type TicketRow,
} from '../modules/tickets.js';
import { IMPACTS, PRIORITIES, STATUS_LABELS, TICKET_ACTIONS, TICKET_TYPES, URGENCIES, type TicketStatus } from '../../shared/domain.js';

const Uuid = Type.String({ format: 'uuid' });
const lit = <T extends string>(vals: readonly T[]) => Type.Union(vals.map((v) => Type.Literal(v)));
const IdParams = Type.Object({ id: Uuid });
const Version = Type.Optional(Type.Integer({ minimum: 1 }));

const ListQuerySchema = Type.Object({
  scope: Type.Optional(lit(['mine', 'assigned', 'team', 'unassigned', 'reports', 'all'] as const)),
  q: Type.Optional(Type.String({ maxLength: 200 })),
  status: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 11 })),
  priority: Type.Optional(Type.Array(Type.String({ maxLength: 4 }), { maxItems: 4 })),
  type: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 4 })),
  categoryId: Type.Optional(Uuid),
  teamId: Type.Optional(Uuid),
  assigneeId: Type.Optional(Type.String({ maxLength: 36 })),
  requesterId: Type.Optional(Uuid),
  departmentId: Type.Optional(Uuid),
  approvalState: Type.Optional(Type.String({ maxLength: 20 })),
  sla: Type.Optional(lit(['breached', 'at_risk', 'on_track'] as const)),
  tag: Type.Optional(Type.String({ maxLength: 40 })),
  createdFrom: Type.Optional(Type.String({ format: 'date-time' })),
  createdTo: Type.Optional(Type.String({ format: 'date-time' })),
  sort: Type.Optional(lit(['created_at', 'updated_at', 'priority', 'number', 'status', 'subject'] as const)),
  dir: Type.Optional(lit(['asc', 'desc'] as const)),
  page: Type.Optional(Type.Integer({ minimum: 1, maximum: 100000 })),
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});

export async function registerTicketRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { pool, config, now } = ctx;
  const tx = <T>(fn: Parameters<typeof withTx<T>>[1]) => withTx(pool, fn);

  app.get('/api/v1/tickets', { schema: { tags: ['tickets'], summary: 'List tickets visible to the caller', querystring: ListQuerySchema } }, async (req) => {
    return listTickets(pool, requireActor(req), req.query as ListQuery);
  });

  app.get('/api/v1/tickets/export.csv', { schema: { tags: ['tickets'], summary: 'Export visible tickets as CSV', querystring: ListQuerySchema } }, async (req, reply) => {
    const actor = requireActor(req);
    const params: unknown[] = [];
    const where = buildTicketFilter(actor, req.query as ListQuery, params);
    const { rows } = await pool.query(
      `SELECT t.number, t.ticket_type, t.subject, t.status, t.priority, rq.display_name AS requester, asg.display_name AS assignee,
              tm.name AS team, c.name AS category, t.department_name, t.created_at, t.first_response_at, t.resolved_at, t.closed_at,
              (s.response_breached_at IS NOT NULL OR s.resolution_breached_at IS NOT NULL) AS sla_breached
       FROM tickets t LEFT JOIN ticket_sla s ON s.ticket_id = t.id JOIN users rq ON rq.id = t.requester_id
       LEFT JOIN users asg ON asg.id = t.assignee_id LEFT JOIN support_teams tm ON tm.id = t.team_id JOIN ticket_categories c ON c.id = t.category_id
       WHERE ${where} ORDER BY t.created_at DESC LIMIT 10000`,
      params,
    );
    await audit(pool, auditCtx(req), 'ticket.export', 'ticket', null, undefined, { rows: rows.length });
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', contentDisposition('attachment', `tickets-${now().toISOString().slice(0, 10)}.csv`));
    return toCsv(
      ['Number', 'Type', 'Subject', 'Status', 'Priority', 'Requester', 'Assignee', 'Team', 'Category', 'Department', 'Created (UTC)', 'First response (UTC)', 'Resolved (UTC)', 'Closed (UTC)', 'SLA breached'],
      rows.map((r) => [r.number, r.ticket_type, r.subject, STATUS_LABELS[r.status as TicketStatus], r.priority, r.requester, r.assignee, r.team, r.category, r.department_name, r.created_at, r.first_response_at, r.resolved_at, r.closed_at, r.sla_breached ? 'Yes' : 'No']),
    );
  });

  app.post('/api/v1/tickets', {
    schema: {
      tags: ['tickets'], summary: 'Create a ticket',
      body: Type.Object({
        type: Type.Optional(lit(TICKET_TYPES)), subject: Type.String({ minLength: 1, maxLength: 200 }), description: Type.String({ minLength: 1, maxLength: 20000 }),
        categoryId: Type.Optional(Type.Union([Uuid, Type.Null()])), subcategoryId: Type.Optional(Type.Union([Uuid, Type.Null()])), serviceId: Type.Optional(Type.Union([Uuid, Type.Null()])),
        impact: Type.Optional(lit(IMPACTS)), urgency: Type.Optional(lit(URGENCIES)),
        requesterId: Type.Optional(Type.Union([Uuid, Type.Null()])), beneficiaryId: Type.Optional(Type.Union([Uuid, Type.Null()])),
        isSensitive: Type.Optional(Type.Boolean()), tags: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 })), assetId: Type.Optional(Type.Union([Uuid, Type.Null()])),
      }, { additionalProperties: false }),
    },
  }, async (req, reply) => {
    const actor = requireActor(req);
    const t = await tx((db) => createTicket(db, actor, auditCtx(req), req.body as Parameters<typeof createTicket>[3], config.ticketPrefix, now()));
    return reply.code(201).send({ id: t.id, number: t.number, status: t.status });
  });

  app.get('/api/v1/tickets/:id', { schema: { tags: ['tickets'], params: IdParams } }, async (req) => getTicketDetail(pool, requireActor(req), (req.params as { id: string }).id, now()));
  app.get('/api/v1/tickets/:id/timeline', { schema: { tags: ['tickets'], params: IdParams } }, async (req) => getTimeline(pool, requireActor(req), (req.params as { id: string }).id));

  app.patch('/api/v1/tickets/:id', {
    schema: {
      tags: ['tickets'], params: IdParams,
      body: Type.Object({
        subject: Type.Optional(Type.String({ maxLength: 200 })), description: Type.Optional(Type.String({ maxLength: 20000 })), type: Type.Optional(lit(TICKET_TYPES)),
        categoryId: Type.Optional(Uuid), subcategoryId: Type.Optional(Type.Union([Uuid, Type.Null()])), impact: Type.Optional(lit(IMPACTS)), urgency: Type.Optional(lit(URGENCIES)),
        beneficiaryId: Type.Optional(Uuid), tags: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 })), isSensitive: Type.Optional(Type.Boolean()),
        assetId: Type.Optional(Type.Union([Uuid, Type.Null()])), version: Version,
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    await tx((db) => updateTicket(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, req.body as Parameters<typeof updateTicket>[4], now()));
    return { ok: true };
  });

  app.post('/api/v1/tickets/:id/actions', {
    schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ action: lit(TICKET_ACTIONS), reason: Type.Optional(Type.String({ maxLength: 4000 })), resolutionSummary: Type.Optional(Type.String({ maxLength: 10000 })), version: Version }, { additionalProperties: false }) },
  }, async (req) => {
    await tx((db) => performAction(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, req.body as Parameters<typeof performAction>[4], now()));
    return { ok: true };
  });

  app.post('/api/v1/tickets/:id/assign', { schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ assigneeId: Type.Union([Uuid, Type.Null()]), version: Version }, { additionalProperties: false }) } }, async (req) => {
    const b = req.body as { assigneeId: string | null; version?: number };
    await tx((db) => assignTicket(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, b.assigneeId, b.version, now()));
    return { ok: true };
  });

  app.post('/api/v1/tickets/:id/claim', { schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ version: Version }, { additionalProperties: false }) } }, async (req) => {
    const actor = requireActor(req);
    await tx((db) => assignTicket(db, actor, auditCtx(req), (req.params as { id: string }).id, actor.id, (req.body as { version?: number }).version, now()));
    return { ok: true };
  });

  app.post('/api/v1/tickets/:id/transfer', { schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ teamId: Uuid, reason: Type.String({ maxLength: 2000 }), version: Version }, { additionalProperties: false }) } }, async (req) => {
    const b = req.body as { teamId: string; reason: string; version?: number };
    await tx((db) => transferTicket(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, b.teamId, b.reason, b.version, now()));
    return { ok: true };
  });

  app.post('/api/v1/tickets/:id/priority', { schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ priority: lit(PRIORITIES), reason: Type.String({ maxLength: 2000 }), version: Version }, { additionalProperties: false }) } }, async (req) => {
    const b = req.body as { priority: (typeof PRIORITIES)[number]; reason: string; version?: number };
    await tx((db) => overridePriority(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, b.priority, b.reason, b.version, now()));
    return { ok: true };
  });

  app.post('/api/v1/tickets/:id/comments', {
    schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ body: Type.String({ minLength: 1, maxLength: 20000 }), internal: Type.Optional(Type.Boolean()), mentions: Type.Optional(Type.Array(Uuid, { maxItems: 20 })) }, { additionalProperties: false }) },
  }, async (req, reply) => {
    const r = await tx((db) => addComment(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, req.body as Parameters<typeof addComment>[4], now()));
    return reply.code(201).send(r);
  });

  app.post('/api/v1/tickets/:id/follow-up', { schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ description: Type.String({ maxLength: 20000 }) }, { additionalProperties: false }) } }, async (req, reply) => {
    const t = await tx((db) => createFollowUp(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, (req.body as { description: string }).description.trim(), config.ticketPrefix, now()));
    return reply.code(201).send({ id: t.id, number: t.number });
  });

  // ------------------------------------------------------------ attachments
  app.post('/api/v1/tickets/:id/attachments', { schema: { tags: ['attachments'], params: IdParams, consumes: ['multipart/form-data'] } }, async (req, reply) => {
    const actor = requireActor(req);
    const id = (req.params as { id: string }).id;
    const settings = await getSetting(pool, 'attachments');
    const t = await requireVisibleTicket<TicketRow>(pool, actor, id);
    const staff = canWork(actor, t);
    if (!staff && !isParticipant(actor, t)) throw forbidden('Only participants and support staff can attach files.');
    if (['closed', 'cancelled', 'rejected'].includes(t.status)) throw conflict('Files cannot be added to closed tickets.', 'invalid_transition');
    if (!req.isMultipart()) throw badRequest('Upload files as multipart/form-data.');
    const files: Array<{ name: string; buf: Buffer; type: string }> = [];
    let internal = false;
    for await (const part of req.parts({ limits: { fileSize: settings.maxFileBytes, files: settings.maxFilesPerSubmission } })) {
      if (part.type === 'field') {
        if (part.fieldname === 'internal') internal = String(part.value) === 'true';
        continue;
      }
      const buf = await part.toBuffer();
      if (part.file.truncated) throw badRequest(`${safeFileName(part.filename)} exceeds the ${Math.round(settings.maxFileBytes / 1048576)} MiB limit.`);
      const name = safeFileName(part.filename);
      files.push({ name, buf, type: detectContentType(buf, name, settings.allowedExtensions) });
    }
    if (!files.length) throw badRequest('Choose at least one file.');
    if (files.length > settings.maxFilesPerSubmission) throw badRequest(`Upload at most ${settings.maxFilesPerSubmission} files at a time.`);
    if (internal && !staff) throw forbidden('Only support staff can add internal attachments.');
    const stored: Array<{ name: string; buf: Buffer; type: string; key: string; sha256: string }> = [];
    for (const f of files) stored.push({ ...f, ...(await ctx.files.save(f.buf)) });
    const ids = await tx(async (db) => {
      const out: string[] = [];
      for (const f of stored) {
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO ticket_attachments (ticket_id, is_internal, uploaded_by, storage_key, file_name, content_type, size_bytes, sha256)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [t.id, internal, actor.id, f.key, f.name, f.type, f.buf.length, f.sha256],
        );
        out.push(rows[0]!.id);
      }
      await db.query(`INSERT INTO ticket_history (ticket_id, actor_id, event, to_value, is_internal) VALUES ($1, $2, 'attachments_added', $3, $4)`, [t.id, actor.id, JSON.stringify({ files: stored.map((f) => f.name) }), internal]);
      await audit(db, auditCtx(req), 'attachment.upload', 'ticket', t.id, undefined, { files: stored.map((f) => ({ name: f.name, size: f.buf.length, type: f.type })), internal });
      return out;
    });
    return reply.code(201).send({ ids });
  });

  app.get('/api/v1/attachments/:id', { schema: { tags: ['attachments'], params: IdParams, querystring: Type.Object({ inline: Type.Optional(Type.Boolean()) }) } }, async (req, reply) => {
    const actor = requireActor(req);
    const { rows } = await pool.query<{ ticket_id: string | null; article_id: string | null; is_internal: boolean; storage_key: string; file_name: string; content_type: string; size_bytes: string }>(
      'SELECT ticket_id, article_id, is_internal, storage_key, file_name, content_type, size_bytes FROM ticket_attachments WHERE id = $1',
      [(req.params as { id: string }).id],
    );
    const a = rows[0];
    if (!a) throw notFound('Attachment');
    if (a.ticket_id) {
      const t = await requireVisibleTicket<TicketRow>(pool, actor, a.ticket_id);
      if (a.is_internal && !canWork(actor, t)) throw notFound('Attachment');
    } else if (a.article_id) {
      const { rows: ar } = await pool.query<{ status: string }>('SELECT status FROM knowledge_articles WHERE id = $1', [a.article_id]);
      const staff = actor.roles.has('agent') || actor.roles.has('admin');
      if (!ar[0] || (ar[0].status !== 'published' && !staff)) throw notFound('Attachment');
    } else {
      throw notFound('Attachment');
    }
    const inline = (req.query as { inline?: boolean }).inline === true && INLINE_SAFE_TYPES.has(a.content_type);
    reply
      .header('content-type', a.content_type)
      .header('content-length', a.size_bytes)
      .header('content-disposition', contentDisposition(inline ? 'inline' : 'attachment', a.file_name))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'none'; sandbox")
      .header('cache-control', 'private, no-store');
    return reply.send(createReadStream(ctx.files.pathOf(a.storage_key)));
  });

  // ------------------------------------------------------------ approvals
  app.get('/api/v1/approvals', { schema: { tags: ['approvals'], querystring: Type.Object({ state: Type.Optional(lit(['pending', 'decided'] as const)) }) } }, async (req) => {
    const actor = requireActor(req);
    const state = (req.query as { state?: string }).state ?? 'pending';
    const { rows } = await pool.query(
      `SELECT a.id, a.state, a.cycle, a.due_at, a.decided_at, a.comment, a.created_at, t.id AS ticket_id, t.number, t.subject, t.ticket_type, t.priority,
              rq.display_name AS requester_name, bf.display_name AS beneficiary_name, sv.name AS service_name
       FROM ticket_approvals a JOIN tickets t ON t.id = a.ticket_id JOIN users rq ON rq.id = t.requester_id JOIN users bf ON bf.id = t.beneficiary_id
       LEFT JOIN service_catalog sv ON sv.id = t.service_id
       WHERE a.approver_id = $1 AND ${state === 'pending' ? "a.state = 'pending'" : "a.state IN ('approved', 'rejected') AND a.decided_by = $1"}
       ORDER BY a.created_at DESC LIMIT 200`,
      [actor.id],
    );
    return { items: rows.map((r) => ({ id: r.id, state: r.state, cycle: r.cycle, dueAt: r.due_at, decidedAt: r.decided_at, comment: r.comment, createdAt: r.created_at, overdue: r.state === 'pending' && r.due_at && r.due_at < now(), ticket: { id: r.ticket_id, number: r.number, subject: r.subject, type: r.ticket_type, priority: r.priority, requesterName: r.requester_name, beneficiaryName: r.beneficiary_name, serviceName: r.service_name } })) };
  });

  app.post('/api/v1/approvals/:id/decision', { schema: { tags: ['approvals'], params: IdParams, body: Type.Object({ decision: lit(['approve', 'reject'] as const), comment: Type.Optional(Type.String({ maxLength: 4000 })) }, { additionalProperties: false }) } }, async (req) => {
    const b = req.body as { decision: 'approve' | 'reject'; comment?: string };
    await tx((db) => decideApproval(db, requireActor(req), auditCtx(req), (req.params as { id: string }).id, b.decision, b.comment ?? null, now()));
    return { ok: true };
  });

  // ------------------------------------------------------------ feedback
  app.put('/api/v1/tickets/:id/feedback', { schema: { tags: ['tickets'], params: IdParams, body: Type.Object({ rating: Type.Integer({ minimum: 1, maximum: 5 }), comment: Type.Optional(Type.String({ maxLength: 4000 })) }, { additionalProperties: false }) } }, async (req) => {
    const actor = requireActor(req);
    const b = req.body as { rating: number; comment?: string };
    await tx(async (db) => {
      const t = await requireVisibleTicket<TicketRow>(db, actor, (req.params as { id: string }).id, { forUpdate: true });
      if (!isParticipant(actor, t)) throw forbidden('Only the requester or beneficiary can give feedback.');
      if (!['resolved', 'closed'].includes(t.status)) throw conflict('Feedback can be given once the ticket is resolved.', 'invalid_transition');
      const wf = await getSetting(db, 'workflow');
      const { rows } = await db.query<{ author_id: string; created_at: Date; rating: number; comment: string | null }>('SELECT author_id, created_at, rating, comment FROM ticket_feedback WHERE ticket_id = $1', [t.id]);
      const existing = rows[0];
      if (existing) {
        if (existing.author_id !== actor.id) throw conflict('Feedback has already been given for this ticket.', 'feedback_exists');
        if (now().getTime() - existing.created_at.getTime() > wf.feedbackEditDays * 86_400_000) throw conflict('The feedback edit window has passed.', 'feedback_locked');
        await db.query('UPDATE ticket_feedback SET rating = $2, comment = $3, updated_at = $4 WHERE ticket_id = $1', [t.id, b.rating, b.comment?.trim() || null, now()]);
        await audit(db, auditCtx(req), 'feedback.update', 'ticket', t.id, { rating: existing.rating }, { rating: b.rating });
      } else {
        await db.query('INSERT INTO ticket_feedback (ticket_id, author_id, rating, comment, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)', [t.id, actor.id, b.rating, b.comment?.trim() || null, now()]);
        await db.query(`INSERT INTO ticket_history (ticket_id, actor_id, event, to_value) VALUES ($1, $2, 'feedback_given', $3)`, [t.id, actor.id, JSON.stringify({ rating: b.rating })]);
        await audit(db, auditCtx(req), 'feedback.create', 'ticket', t.id, undefined, { rating: b.rating });
      }
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ in-app notifications
  app.get('/api/v1/notifications', { schema: { tags: ['notifications'], querystring: Type.Object({ unread: Type.Optional(Type.Boolean()), page: Type.Optional(Type.Integer({ minimum: 1 })), pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })) }) } }, async (req) => {
    const actor = requireActor(req);
    const q = req.query as { unread?: boolean; page?: number; pageSize?: number };
    const pageSize = q.pageSize ?? 25;
    const page = q.page ?? 1;
    const { rows } = await pool.query(
      `SELECT id, kind, title, body, link, read_at, created_at, count(*) OVER () AS total FROM notifications
       WHERE user_id = $1 AND ($2::boolean IS NOT TRUE OR read_at IS NULL) ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [actor.id, q.unread ?? null, pageSize, (page - 1) * pageSize],
    );
    return { items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, link: r.link, read: !!r.read_at, createdAt: r.created_at })), total: Number(rows[0]?.total ?? 0), page, pageSize };
  });
  app.get('/api/v1/notifications/unread-count', { schema: { tags: ['notifications'] } }, async (req) => {
    const { rows } = await pool.query<{ c: string }>('SELECT count(*) AS c FROM notifications WHERE user_id = $1 AND read_at IS NULL', [requireActor(req).id]);
    return { count: Number(rows[0]?.c ?? 0) };
  });
  app.post('/api/v1/notifications/:id/read', { schema: { tags: ['notifications'], params: IdParams, body: Type.Optional(Type.Object({ read: Type.Optional(Type.Boolean()) })) } }, async (req) => {
    const read = (req.body as { read?: boolean } | undefined)?.read ?? true;
    await pool.query(`UPDATE notifications SET read_at = CASE WHEN $3 THEN coalesce(read_at, now()) ELSE NULL END WHERE id = $1 AND user_id = $2`, [(req.params as { id: string }).id, requireActor(req).id, read]);
    return { ok: true };
  });
  app.post('/api/v1/notifications/read-all', { schema: { tags: ['notifications'] } }, async (req) => {
    await pool.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [requireActor(req).id]);
    return { ok: true };
  });
}
