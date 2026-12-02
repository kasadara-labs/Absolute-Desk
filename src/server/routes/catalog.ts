import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type AppContext, auditCtx, requireActor } from '../app.js';
import { withTx } from '../db/pool.js';
import { isStaff } from '../lib/actor.js';
import { audit } from '../lib/audit.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { ticketVisibilitySql } from '../lib/ticket-access.js';

const Uuid = Type.String({ format: 'uuid' });
const ASSET_STATUSES = ['in_use', 'in_stock', 'in_repair', 'retired', 'lost'] as const;
const AssetBody = Type.Object({
  tag: Type.String({ minLength: 1, maxLength: 64 }), assetType: Type.String({ minLength: 1, maxLength: 60 }),
  manufacturer: Type.Optional(Type.String({ maxLength: 100 })), model: Type.Optional(Type.String({ maxLength: 100 })),
  serialNumber: Type.Optional(Type.String({ maxLength: 100 })), assignedUserId: Type.Optional(Type.Union([Uuid, Type.Null()])),
  locationId: Type.Optional(Type.Union([Uuid, Type.Null()])), status: Type.Optional(Type.Union(ASSET_STATUSES.map((s) => Type.Literal(s)))),
}, { additionalProperties: false });

export async function registerCatalogRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { pool } = ctx;

  app.get('/api/v1/catalog/categories', { schema: { tags: ['catalog'] } }, async () => {
    const { rows } = await pool.query(
      `SELECT id, parent_id, name, requires_approval FROM ticket_categories WHERE is_active
       AND (parent_id IS NULL OR parent_id IN (SELECT id FROM ticket_categories WHERE is_active)) ORDER BY sort_order, name`,
    );
    const top = rows.filter((r) => !r.parent_id);
    return { items: top.map((c) => ({ id: c.id, name: c.name, requiresApproval: c.requires_approval, subcategories: rows.filter((s) => s.parent_id === c.id).map((s) => ({ id: s.id, name: s.name, requiresApproval: s.requires_approval })) })) };
  });

  app.get('/api/v1/catalog/services', { schema: { tags: ['catalog'] } }, async () => {
    const { rows } = await pool.query(
      `SELECT s.id, s.name, s.description, s.ticket_type, s.category_id, s.subcategory_id, s.default_impact, s.default_urgency, s.requires_approval,
              c.name AS category_name, t.name AS team_name
       FROM service_catalog s JOIN ticket_categories c ON c.id = s.category_id LEFT JOIN support_teams t ON t.id = s.team_id
       WHERE s.is_active ORDER BY s.sort_order, s.name`,
    );
    return { items: rows.map((s) => ({ id: s.id, name: s.name, description: s.description, type: s.ticket_type, categoryId: s.category_id, subcategoryId: s.subcategory_id, categoryName: s.category_name, teamName: s.team_name, defaultImpact: s.default_impact, defaultUrgency: s.default_urgency, requiresApproval: s.requires_approval })) };
  });

  app.get('/api/v1/teams', { schema: { tags: ['catalog'] } }, async () => {
    const { rows } = await pool.query('SELECT id, name, is_default FROM support_teams WHERE is_active ORDER BY name');
    return { items: rows.map((r) => ({ id: r.id, name: r.name, isDefault: r.is_default })) };
  });

  app.get('/api/v1/teams/:id/members', { schema: { tags: ['catalog'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const actor = requireActor(req);
    if (!isStaff(actor)) throw forbidden();
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name, m.is_lead,
              (SELECT count(*) FROM tickets t WHERE t.assignee_id = u.id AND t.status IN ('assigned', 'in_progress', 'on_hold', 'awaiting_employee', 'reopened')) AS open_count
       FROM support_team_members m JOIN users u ON u.id = m.user_id
       WHERE m.team_id = $1 AND u.is_active AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role_code = 'agent')
       ORDER BY u.display_name`,
      [(req.params as { id: string }).id],
    );
    return { items: rows.map((r) => ({ id: r.id, displayName: r.display_name, isLead: r.is_lead, openCount: Number(r.open_count) })) };
  });

  app.get('/api/v1/users/search', { schema: { tags: ['catalog'], querystring: Type.Object({ q: Type.String({ minLength: 1, maxLength: 100 }), role: Type.Optional(Type.String({ maxLength: 10 })) }) } }, async (req) => {
    requireActor(req);
    const { q, role } = req.query as { q: string; role?: string };
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name, u.email, d.name AS department FROM users u LEFT JOIN departments d ON d.id = u.department_id
       WHERE u.is_active AND (u.display_name ILIKE $1 OR u.email ILIKE $1 OR u.employee_id ILIKE $1)
       AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role_code = $2))
       ORDER BY u.display_name LIMIT 20`,
      [like, role && ['manager', 'agent', 'admin'].includes(role) ? role : null],
    );
    return { items: rows.map((r) => ({ id: r.id, displayName: r.display_name, email: r.email, department: r.department })) };
  });

  // ------------------------------------------------------------ assets
  const assetRow = (r: Record<string, unknown>, staff: boolean) => ({
    id: r.id, tag: r.tag, type: r.asset_type, manufacturer: r.manufacturer, model: r.model, status: r.status,
    serialNumber: staff ? r.serial_number : undefined, assignedUser: staff && r.assigned_user_id ? { id: r.assigned_user_id, name: r.assigned_name } : undefined,
    location: r.location_name ?? null, updatedAt: r.updated_at,
  });
  const ASSET_SELECT = `SELECT a.*, u.display_name AS assigned_name, l.name AS location_name FROM assets a LEFT JOIN users u ON u.id = a.assigned_user_id LEFT JOIN locations l ON l.id = a.location_id`;

  app.get('/api/v1/assets/mine', { schema: { tags: ['assets'] } }, async (req) => {
    const { rows } = await pool.query(`${ASSET_SELECT} WHERE a.assigned_user_id = $1 ORDER BY a.tag`, [requireActor(req).id]);
    return { items: rows.map((r) => assetRow(r, false)) };
  });

  app.get('/api/v1/assets', { schema: { tags: ['assets'], querystring: Type.Object({ q: Type.Optional(Type.String({ maxLength: 100 })), page: Type.Optional(Type.Integer({ minimum: 1 })), pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })) }) } }, async (req) => {
    const actor = requireActor(req);
    if (!isStaff(actor)) throw forbidden();
    const { q, page = 1, pageSize = 25 } = req.query as { q?: string; page?: number; pageSize?: number };
    const like = q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const { rows } = await pool.query(
      `${ASSET_SELECT} WHERE ($1::text IS NULL OR a.tag ILIKE $1 OR a.serial_number ILIKE $1 OR a.model ILIKE $1 OR u.display_name ILIKE $1)
       ORDER BY a.tag LIMIT $2 OFFSET $3`,
      [like, pageSize, (page - 1) * pageSize],
    );
    const { rows: c } = await pool.query<{ c: string }>(`SELECT count(*) AS c FROM assets a LEFT JOIN users u ON u.id = a.assigned_user_id WHERE ($1::text IS NULL OR a.tag ILIKE $1 OR a.serial_number ILIKE $1 OR a.model ILIKE $1 OR u.display_name ILIKE $1)`, [like]);
    return { items: rows.map((r) => assetRow(r, true)), total: Number(c[0]?.c ?? 0), page, pageSize };
  });

  app.get('/api/v1/assets/:id', { schema: { tags: ['assets'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const actor = requireActor(req);
    const { rows } = await pool.query(`${ASSET_SELECT} WHERE a.id = $1`, [(req.params as { id: string }).id]);
    const a = rows[0];
    if (!a || (!isStaff(actor) && a.assigned_user_id !== actor.id)) throw notFound('Asset');
    const params: unknown[] = [a.id];
    const vis = ticketVisibilitySql(actor, 't', params);
    const { rows: tickets } = await pool.query(`SELECT t.id, t.number, t.subject, t.status, t.priority, t.created_at FROM tickets t WHERE t.asset_id = $1 AND ${vis} ORDER BY t.created_at DESC LIMIT 100`, params);
    return { ...assetRow(a, isStaff(actor)), tickets: tickets.map((t) => ({ id: t.id, number: t.number, subject: t.subject, status: t.status, priority: t.priority, createdAt: t.created_at })) };
  });

  const writeAsset = async (req: FastifyRequest, id: string | null) => {
    const actor = requireActor(req);
    if (!isStaff(actor)) throw forbidden();
    const b = req.body as { tag: string; assetType: string; manufacturer?: string; model?: string; serialNumber?: string; assignedUserId?: string | null; locationId?: string | null; status?: string };
    return withTx(pool, async (db) => {
      try {
        const vals = [b.tag.trim(), b.assetType.trim(), b.manufacturer?.trim() ?? '', b.model?.trim() ?? '', b.serialNumber?.trim() ?? '', b.assignedUserId ?? null, b.locationId ?? null, b.status ?? 'in_use'];
        const { rows } = id
          ? await db.query(`UPDATE assets SET tag=$2, asset_type=$3, manufacturer=$4, model=$5, serial_number=$6, assigned_user_id=$7, location_id=$8, status=$9, updated_at=now() WHERE id=$1 RETURNING id`, [id, ...vals])
          : await db.query(`INSERT INTO assets (tag, asset_type, manufacturer, model, serial_number, assigned_user_id, location_id, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, vals);
        if (!rows[0]) throw notFound('Asset');
        await audit(db, auditCtx(req), id ? 'asset.update' : 'asset.create', 'asset', rows[0].id, undefined, { tag: b.tag, status: b.status, assignedUserId: b.assignedUserId });
        return { id: rows[0].id as string };
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw badRequest('An asset with this tag already exists.', { tag: 'Use a unique asset tag.' });
        if ((err as { code?: string }).code === '23503') throw badRequest('The assigned user or location does not exist.');
        throw err;
      }
    });
  };
  app.post('/api/v1/assets', { schema: { tags: ['assets'], body: AssetBody } }, async (req, reply) => reply.code(201).send(await writeAsset(req, null)));
  app.put('/api/v1/assets/:id', { schema: { tags: ['assets'], params: Type.Object({ id: Uuid }), body: AssetBody } }, async (req) => writeAsset(req, (req.params as { id: string }).id));
}
