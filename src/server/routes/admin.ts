import { readFile } from 'node:fs/promises';
import { Type, type TSchema } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type AppContext, auditCtx, requireActor } from '../app.js';
import { revokeUserSessions } from '../auth/sessions.js';
import { type Queryable, withTx } from '../db/pool.js';
import { type Actor, isAdmin } from '../lib/actor.js';
import { audit } from '../lib/audit.js';
import { isValidTimeZone } from '../lib/business-time.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSetting, SETTING_DEFAULTS, type SettingsMap } from '../lib/settings.js';
import { reassignApproval } from '../modules/approvals.js';
import * as branding from '../modules/branding.js';
import { safeFileName } from '../modules/files.js';
import { IMPACTS, PRIORITIES, ROLES, TICKET_TYPES, URGENCIES, type Role } from '../../shared/domain.js';

const Uuid = Type.String({ format: 'uuid' });
const IdParams = Type.Object({ id: Uuid });
const lit = <T extends string>(vals: readonly T[]) => Type.Union(vals.map((v) => Type.Literal(v)));
const opt = <T extends TSchema>(s: T) => Type.Optional(s);
const nullable = <T extends TSchema>(s: T) => Type.Optional(Type.Union([s, Type.Null()]));

function requireAdmin(req: FastifyRequest): Actor {
  const a = requireActor(req);
  if (!isAdmin(a)) throw forbidden('Administrator access is required.');
  return a;
}

const COLUMN_MAP: Record<string, string> = {
  name: 'name', description: 'description', isActive: 'is_active', isDefault: 'is_default', defaultTeamId: 'default_team_id',
  requiresApproval: 'requires_approval', approverId: 'approver_id', sortOrder: 'sort_order', parentId: 'parent_id', type: 'ticket_type',
  categoryId: 'category_id', subcategoryId: 'subcategory_id', teamId: 'team_id', defaultImpact: 'default_impact', defaultUrgency: 'default_urgency',
  slaPolicyId: 'sla_policy_id', employeeId: 'employee_id', departmentId: 'department_id', designation: 'designation', managerId: 'manager_id',
  locationId: 'location_id', responseMinutes: 'response_minutes', resolutionMinutes: 'resolution_minutes', calendarId: 'calendar_id',
  pauseStatuses: 'pause_statuses', timezone: 'timezone', workDays: 'work_days', startMinute: 'start_minute', endMinute: 'end_minute',
};

/** Generic audited partial update on an allow-listed table. Column names come only from COLUMN_MAP. */
async function patchRow(db: Queryable, req: FastifyRequest, table: string, id: string, body: Record<string, unknown>, extraSet = ''): Promise<void> {
  const entries = Object.entries(body).filter(([k, v]) => COLUMN_MAP[k] && v !== undefined);
  if (!entries.length && !extraSet) return;
  const { rows: before } = await db.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
  if (!before[0]) throw notFound();
  const params: unknown[] = [id];
  const sets = entries.map(([k, v]) => {
    params.push(v);
    return `${COLUMN_MAP[k]} = $${params.length}`;
  });
  if (extraSet) sets.push(extraSet);
  try {
    await db.query(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = $1`, params);
  } catch (err) {
    throw mapDbError(err);
  }
  await audit(db, auditCtx(req), `config.${table}.update`, table, id, before[0], Object.fromEntries(entries));
}

function mapDbError(err: unknown): unknown {
  const code = (err as { code?: string }).code;
  if (code === '23505') return conflict('A record with this name already exists.', 'duplicate');
  if (code === '23503') return badRequest('A referenced record does not exist.');
  if (code === '23514') return badRequest('The values violate a configuration rule.');
  return err;
}

async function insertRow(db: Queryable, req: FastifyRequest, table: string, body: Record<string, unknown>): Promise<string> {
  const entries = Object.entries(body).filter(([k, v]) => COLUMN_MAP[k] && v !== undefined);
  const cols = entries.map(([k]) => COLUMN_MAP[k]);
  try {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      entries.map(([, v]) => v),
    );
    await audit(db, auditCtx(req), `config.${table}.create`, table, rows[0]!.id, undefined, Object.fromEntries(entries));
    return rows[0]!.id;
  } catch (err) {
    throw mapDbError(err);
  }
}

function validateSetting<K extends keyof SettingsMap>(key: K, value: unknown): SettingsMap[K] {
  const v = value as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const intIn = (k: string, min: number, max: number) => {
    if (!Number.isInteger(v[k]) || (v[k] as number) < min || (v[k] as number) > max) errors[k] = `Enter a whole number between ${min} and ${max}.`;
  };
  switch (key) {
    case 'priority_matrix':
      for (const i of IMPACTS) for (const u of URGENCIES) if (!PRIORITIES.includes((v?.[i] as Record<string, string> | undefined)?.[u] as (typeof PRIORITIES)[number])) errors[`${i}.${u}`] = 'Choose P1-P4.';
      break;
    case 'workflow':
      intIn('autoCloseDays', 1, 90); intIn('reopenWindowDays', 0, 90); intIn('approvalDueHours', 1, 720); intIn('approvalReminderHours', 1, 720); intIn('slaWarningPercent', 50, 99); intIn('feedbackEditDays', 0, 90);
      break;
    case 'attachments': {
      intIn('maxFileBytes', 1024, 25 * 1024 * 1024); intIn('maxFilesPerSubmission', 1, 10);
      const allowed = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'txt', 'log', 'csv', 'docx', 'xlsx', 'pptx'];
      if (!Array.isArray(v.allowedExtensions) || !v.allowedExtensions.every((e) => allowed.includes(e as string))) errors.allowedExtensions = `Choose from: ${allowed.join(', ')}.`;
      break;
    }
    case 'display':
      if (typeof v.defaultTimezone !== 'string' || !isValidTimeZone(v.defaultTimezone)) errors.defaultTimezone = 'Choose a valid IANA time zone.';
      break;
    case 'retention':
      if (typeof v.enabled !== 'boolean') errors.enabled = 'Must be true or false.';
      if (v.closedTicketRetentionDays !== null && (!Number.isInteger(v.closedTicketRetentionDays) || (v.closedTicketRetentionDays as number) < 365)) errors.closedTicketRetentionDays = 'Use null or at least 365 days.';
      intIn('notificationRetentionDays', 7, 3650);
      break;
  }
  if (Object.keys(errors).length) throw badRequest('The setting is invalid.', errors);
  if (key === 'priority_matrix') return v as unknown as SettingsMap[K];
  const known = Object.keys(SETTING_DEFAULTS[key] as object);
  return Object.fromEntries(Object.entries(v).filter(([k]) => known.includes(k))) as SettingsMap[K];
}

export async function registerAdminRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { pool, config } = ctx;
  const tx = <T>(fn: (db: Queryable) => Promise<T>) => withTx(pool, fn);
  const tags = ['admin'];

  // ------------------------------------------------------------ users and roles
  app.get('/api/v1/admin/users', { schema: { tags, querystring: Type.Object({ q: opt(Type.String({ maxLength: 100 })), role: opt(lit(ROLES)), active: opt(Type.Boolean()), page: opt(Type.Integer({ minimum: 1 })), pageSize: opt(Type.Integer({ minimum: 1, maximum: 100 })) }) } }, async (req) => {
    requireAdmin(req);
    const { q, role, active, page = 1, pageSize = 25 } = req.query as { q?: string; role?: string; active?: boolean; page?: number; pageSize?: number };
    const like = q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name, u.email, u.employee_id, u.designation, u.is_active, u.last_login_at, u.manager_id, u.department_id, u.location_id,
              d.name AS department, m.display_name AS manager_name, l.name AS location,
              array(SELECT role_code FROM user_roles r WHERE r.user_id = u.id ORDER BY role_code) AS roles, count(*) OVER () AS total
       FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN users m ON m.id = u.manager_id LEFT JOIN locations l ON l.id = u.location_id
       WHERE ($1::text IS NULL OR u.display_name ILIKE $1 OR u.email ILIKE $1 OR u.employee_id ILIKE $1)
         AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role_code = $2))
         AND ($3::boolean IS NULL OR u.is_active = $3)
       ORDER BY u.display_name LIMIT $4 OFFSET $5`,
      [like, role ?? null, active ?? null, pageSize, (page - 1) * pageSize],
    );
    return {
      items: rows.map((r) => ({ id: r.id, displayName: r.display_name, email: r.email, employeeId: r.employee_id, designation: r.designation, isActive: r.is_active, lastLoginAt: r.last_login_at, department: r.department, departmentId: r.department_id, manager: r.manager_id ? { id: r.manager_id, name: r.manager_name } : null, location: r.location, locationId: r.location_id, roles: r.roles })),
      total: Number(rows[0]?.total ?? 0), page, pageSize,
    };
  });

  app.patch('/api/v1/admin/users/:id', {
    schema: { tags, params: IdParams, body: Type.Object({ employeeId: nullable(Type.String({ maxLength: 64 })), designation: nullable(Type.String({ maxLength: 120 })), departmentId: nullable(Uuid), managerId: nullable(Uuid), locationId: nullable(Uuid), isActive: opt(Type.Boolean()) }, { additionalProperties: false }) },
  }, async (req) => {
    const admin = requireAdmin(req);
    const id = (req.params as { id: string }).id;
    const body = req.body as { managerId?: string | null; isActive?: boolean };
    await tx(async (db) => {
      if (body.isActive === false && id === admin.id) throw badRequest('You cannot deactivate your own account.');
      if (body.managerId) {
        if (body.managerId === id) throw badRequest('A user cannot be their own manager.', { managerId: 'Choose a different manager.' });
        // Reject cycles in the reporting hierarchy.
        const { rows } = await db.query(
          `WITH RECURSIVE chain AS (SELECT id, manager_id, 1 AS depth FROM users WHERE id = $1 UNION ALL
             SELECT u.id, u.manager_id, c.depth + 1 FROM users u JOIN chain c ON u.id = c.manager_id WHERE c.depth < 50)
           SELECT 1 FROM chain WHERE id = $2`, [body.managerId, id]);
        if (rows.length) throw badRequest('This would create a reporting loop.', { managerId: 'Choose a manager outside this user\'s reporting chain.' });
      }
      await patchRow(db, req, 'users', id, req.body as Record<string, unknown>, 'updated_at = now()');
      if (body.managerId !== undefined) await db.query(`UPDATE users SET manager_source = 'manual' WHERE id = $1`, [id]);
      if (body.isActive === false) {
        const n = await revokeUserSessions(db, id);
        await audit(db, auditCtx(req), 'user.deactivate', 'user', id, undefined, { sessionsRevoked: n });
      }
    });
    return { ok: true };
  });

  app.put('/api/v1/admin/users/:id/roles', { schema: { tags, params: IdParams, body: Type.Object({ roles: Type.Array(lit(ROLES), { maxItems: 4 }) }, { additionalProperties: false }) } }, async (req) => {
    const admin = requireAdmin(req);
    const id = (req.params as { id: string }).id;
    const roles = new Set<Role>([...(req.body as { roles: Role[] }).roles, 'employee']);
    await tx(async (db) => {
      await db.query('LOCK TABLE user_roles IN SHARE ROW EXCLUSIVE MODE');
      const { rows: cur } = await db.query<{ role_code: Role }>('SELECT role_code FROM user_roles WHERE user_id = $1', [id]);
      const { rows: exists } = await db.query('SELECT 1 FROM users WHERE id = $1', [id]);
      if (!exists.length) throw notFound('User');
      const before = cur.map((r) => r.role_code).sort();
      if (before.includes('admin') && !roles.has('admin')) {
        if (id === admin.id) throw badRequest('You cannot remove your own administrator role.');
        const { rows } = await db.query<{ c: string }>(`SELECT count(*) AS c FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role_code = 'admin' AND u.is_active`);
        if (Number(rows[0]?.c) <= 1) throw badRequest('At least one active administrator is required.');
      }
      await db.query('DELETE FROM user_roles WHERE user_id = $1 AND NOT (role_code = ANY($2::text[]))', [id, [...roles]]);
      await db.query('INSERT INTO user_roles (user_id, role_code, granted_by) SELECT $1, r, $3 FROM unnest($2::text[]) r ON CONFLICT DO NOTHING', [id, [...roles], admin.id]);
      await audit(db, auditCtx(req), 'role.change', 'user', id, { roles: before }, { roles: [...roles].sort() });
    });
    return { ok: true };
  });

  app.post('/api/v1/admin/users/:id/revoke-sessions', { schema: { tags, params: IdParams } }, async (req) => {
    requireAdmin(req);
    const id = (req.params as { id: string }).id;
    const n = await tx(async (db) => {
      const c = await revokeUserSessions(db, id);
      await audit(db, auditCtx(req), 'user.revoke_sessions', 'user', id, undefined, { sessionsRevoked: c });
      return c;
    });
    return { revoked: n };
  });

  // ------------------------------------------------------------ departments and locations
  for (const table of ['departments', 'locations'] as const) {
    app.get(`/api/v1/admin/${table}`, { schema: { tags } }, async (req) => {
      requireActor(req);
      const { rows } = await pool.query(`SELECT id, name, is_active FROM ${table} ORDER BY name`);
      return { items: rows.map((r) => ({ id: r.id, name: r.name, isActive: r.is_active })) };
    });
    app.post(`/api/v1/admin/${table}`, { schema: { tags, body: Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false }) } }, async (req, reply) => {
      requireAdmin(req);
      return reply.code(201).send({ id: await tx((db) => insertRow(db, req, table, { name: (req.body as { name: string }).name.trim() })) });
    });
    app.patch(`/api/v1/admin/${table}/:id`, { schema: { tags, params: IdParams, body: Type.Object({ name: opt(Type.String({ minLength: 1, maxLength: 200 })), isActive: opt(Type.Boolean()) }, { additionalProperties: false }) } }, async (req) => {
      requireAdmin(req);
      await tx((db) => patchRow(db, req, table, (req.params as { id: string }).id, req.body as Record<string, unknown>));
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ teams
  app.get('/api/v1/admin/teams', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const { rows } = await pool.query(
      `SELECT t.id, t.name, t.description, t.is_default, t.is_active,
              coalesce(json_agg(json_build_object('userId', u.id, 'displayName', u.display_name, 'isLead', m.is_lead) ORDER BY u.display_name) FILTER (WHERE u.id IS NOT NULL), '[]') AS members,
              (SELECT count(*) FROM tickets x WHERE x.team_id = t.id AND x.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected'))::int AS open_tickets
       FROM support_teams t LEFT JOIN support_team_members m ON m.team_id = t.id LEFT JOIN users u ON u.id = m.user_id
       GROUP BY t.id ORDER BY t.name`,
    );
    return { items: rows.map((r) => ({ id: r.id, name: r.name, description: r.description, isDefault: r.is_default, isActive: r.is_active, members: r.members, openTickets: r.open_tickets })) };
  });
  const TeamBody = { name: opt(Type.String({ minLength: 1, maxLength: 120 })), description: opt(Type.String({ maxLength: 500 })), isDefault: opt(Type.Boolean()), isActive: opt(Type.Boolean()) };
  app.post('/api/v1/admin/teams', { schema: { tags, body: Type.Object({ ...TeamBody, name: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false }) } }, async (req, reply) => {
    requireAdmin(req);
    return reply.code(201).send({ id: await tx(async (db) => {
      if ((req.body as { isDefault?: boolean }).isDefault) await db.query('UPDATE support_teams SET is_default = false WHERE is_default');
      return insertRow(db, req, 'support_teams', req.body as Record<string, unknown>);
    }) });
  });
  app.patch('/api/v1/admin/teams/:id', { schema: { tags, params: IdParams, body: Type.Object(TeamBody, { additionalProperties: false }) } }, async (req) => {
    requireAdmin(req);
    const b = req.body as { isDefault?: boolean; isActive?: boolean };
    await tx(async (db) => {
      const { rows } = await db.query<{ is_default: boolean }>('SELECT is_default FROM support_teams WHERE id = $1', [(req.params as { id: string }).id]);
      if (rows[0]?.is_default && (b.isActive === false || b.isDefault === false)) throw badRequest('Choose another default triage team before changing this one.');
      if (b.isDefault) await db.query('UPDATE support_teams SET is_default = false WHERE is_default AND id <> $1', [(req.params as { id: string }).id]);
      await patchRow(db, req, 'support_teams', (req.params as { id: string }).id, req.body as Record<string, unknown>);
    });
    return { ok: true };
  });
  app.put('/api/v1/admin/teams/:id/members', { schema: { tags, params: IdParams, body: Type.Object({ members: Type.Array(Type.Object({ userId: Uuid, isLead: Type.Boolean() }), { maxItems: 500 }) }, { additionalProperties: false }) } }, async (req) => {
    requireAdmin(req);
    const id = (req.params as { id: string }).id;
    const members = (req.body as { members: Array<{ userId: string; isLead: boolean }> }).members;
    await tx(async (db) => {
      const { rows: before } = await db.query('SELECT user_id, is_lead FROM support_team_members WHERE team_id = $1', [id]);
      await db.query('DELETE FROM support_team_members WHERE team_id = $1', [id]);
      for (const m of members) await db.query('INSERT INTO support_team_members (team_id, user_id, is_lead) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, m.userId, m.isLead]).catch((e) => { throw mapDbError(e); });
      await audit(db, auditCtx(req), 'team.members', 'support_team', id, before, members);
    });
    return { ok: true };
  });
  app.post('/api/v1/admin/teams/:id/reassign-open', { schema: { tags, params: IdParams, body: Type.Object({ targetTeamId: Uuid }, { additionalProperties: false }) } }, async (req) => {
    requireAdmin(req);
    const from = (req.params as { id: string }).id;
    const to = (req.body as { targetTeamId: string }).targetTeamId;
    const n = await tx(async (db) => {
      const { rows } = await db.query<{ is_active: boolean }>('SELECT is_active FROM support_teams WHERE id = $1', [to]);
      if (!rows[0]?.is_active) throw badRequest('Choose an active target team.');
      const r = await db.query<{ id: string }>(
        `UPDATE tickets SET team_id = $2, assignee_id = CASE WHEN EXISTS (SELECT 1 FROM support_team_members m WHERE m.team_id = $2 AND m.user_id = tickets.assignee_id) THEN assignee_id END,
           status = CASE WHEN status IN ('assigned', 'in_progress') AND NOT EXISTS (SELECT 1 FROM support_team_members m WHERE m.team_id = $2 AND m.user_id = tickets.assignee_id) THEN 'open' ELSE status END,
           updated_at = now(), version = version + 1
         WHERE team_id = $1 AND status NOT IN ('resolved', 'closed', 'cancelled', 'rejected') RETURNING id`, [from, to]);
      for (const t of r.rows) await db.query(`INSERT INTO ticket_history (ticket_id, actor_id, event, from_value, to_value, reason) VALUES ($1, $2, 'transferred', $3, $4, 'Bulk reassignment by administrator')`, [t.id, requireActor(req).id, JSON.stringify({ teamId: from }), JSON.stringify({ teamId: to })]);
      await audit(db, auditCtx(req), 'team.reassign_open', 'support_team', from, undefined, { targetTeamId: to, tickets: r.rowCount });
      return r.rowCount ?? 0;
    });
    return { moved: n };
  });

  // ------------------------------------------------------------ categories and service catalog
  app.get('/api/v1/admin/categories', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const { rows } = await pool.query(`SELECT c.*, t.name AS team_name, u.display_name AS approver_name FROM ticket_categories c LEFT JOIN support_teams t ON t.id = c.default_team_id LEFT JOIN users u ON u.id = c.approver_id ORDER BY c.parent_id NULLS FIRST, c.sort_order, c.name`);
    return { items: rows.map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, defaultTeamId: r.default_team_id, teamName: r.team_name, requiresApproval: r.requires_approval, approverId: r.approver_id, approverName: r.approver_name, isActive: r.is_active, sortOrder: r.sort_order })) };
  });
  const CatBody = { name: opt(Type.String({ minLength: 1, maxLength: 120 })), parentId: nullable(Uuid), defaultTeamId: nullable(Uuid), requiresApproval: opt(Type.Boolean()), approverId: nullable(Uuid), isActive: opt(Type.Boolean()), sortOrder: opt(Type.Integer({ minimum: 0, maximum: 10000 })) };
  app.post('/api/v1/admin/categories', { schema: { tags, body: Type.Object({ ...CatBody, name: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false }) } }, async (req, reply) => {
    requireAdmin(req);
    const b = req.body as { parentId?: string | null };
    return reply.code(201).send({ id: await tx(async (db) => {
      if (b.parentId) {
        const { rows } = await db.query('SELECT parent_id FROM ticket_categories WHERE id = $1', [b.parentId]);
        if (!rows[0] || rows[0].parent_id) throw badRequest('Subcategories can only be created under a top-level category.');
      }
      return insertRow(db, req, 'ticket_categories', req.body as Record<string, unknown>);
    }) });
  });
  app.patch('/api/v1/admin/categories/:id', { schema: { tags, params: IdParams, body: Type.Object({ ...CatBody, parentId: Type.Optional(Type.Never()) }, { additionalProperties: false }) } }, async (req) => {
    requireAdmin(req);
    await tx((db) => patchRow(db, req, 'ticket_categories', (req.params as { id: string }).id, req.body as Record<string, unknown>));
    return { ok: true };
  });

  app.get('/api/v1/admin/services', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const { rows } = await pool.query(`SELECT s.*, c.name AS category_name, t.name AS team_name FROM service_catalog s JOIN ticket_categories c ON c.id = s.category_id LEFT JOIN support_teams t ON t.id = s.team_id ORDER BY s.sort_order, s.name`);
    return { items: rows.map((r) => ({ id: r.id, name: r.name, description: r.description, type: r.ticket_type, categoryId: r.category_id, categoryName: r.category_name, subcategoryId: r.subcategory_id, teamId: r.team_id, teamName: r.team_name, defaultImpact: r.default_impact, defaultUrgency: r.default_urgency, requiresApproval: r.requires_approval, approverId: r.approver_id, slaPolicyId: r.sla_policy_id, isActive: r.is_active, sortOrder: r.sort_order })) };
  });
  const SvcBody = {
    name: opt(Type.String({ minLength: 1, maxLength: 160 })), description: opt(Type.String({ maxLength: 2000 })), type: opt(lit(TICKET_TYPES)), categoryId: opt(Uuid), subcategoryId: nullable(Uuid),
    teamId: nullable(Uuid), defaultImpact: opt(lit(IMPACTS)), defaultUrgency: opt(lit(URGENCIES)), requiresApproval: opt(Type.Boolean()), approverId: nullable(Uuid), slaPolicyId: nullable(Uuid),
    isActive: opt(Type.Boolean()), sortOrder: opt(Type.Integer({ minimum: 0, maximum: 10000 })),
  };
  app.post('/api/v1/admin/services', { schema: { tags, body: Type.Object({ ...SvcBody, name: Type.String({ minLength: 1, maxLength: 160 }), type: lit(TICKET_TYPES), categoryId: Uuid }, { additionalProperties: false }) } }, async (req, reply) => {
    requireAdmin(req);
    return reply.code(201).send({ id: await tx((db) => insertRow(db, req, 'service_catalog', req.body as Record<string, unknown>)) });
  });
  app.patch('/api/v1/admin/services/:id', { schema: { tags, params: IdParams, body: Type.Object(SvcBody, { additionalProperties: false }) } }, async (req) => {
    requireAdmin(req);
    await tx((db) => patchRow(db, req, 'service_catalog', (req.params as { id: string }).id, req.body as Record<string, unknown>, 'updated_at = now()'));
    return { ok: true };
  });

  // ------------------------------------------------------------ SLA, calendars, holidays
  app.get('/api/v1/admin/sla', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const policies = (await pool.query('SELECT * FROM sla_policies ORDER BY priority, name')).rows;
    const calendars = (await pool.query(`SELECT c.*, coalesce(json_agg(json_build_object('id', h.id, 'date', to_char(h.holiday_date, 'YYYY-MM-DD'), 'name', h.name) ORDER BY h.holiday_date) FILTER (WHERE h.id IS NOT NULL), '[]') AS holidays FROM business_calendars c LEFT JOIN holidays h ON h.calendar_id = c.id GROUP BY c.id ORDER BY c.name`)).rows;
    return {
      policies: policies.map((p) => ({ id: p.id, name: p.name, priority: p.priority, responseMinutes: p.response_minutes, resolutionMinutes: p.resolution_minutes, calendarId: p.calendar_id, pauseStatuses: p.pause_statuses, isDefault: p.is_default, isActive: p.is_active, version: p.version })),
      calendars: calendars.map((c) => ({ id: c.id, name: c.name, timezone: c.timezone, workDays: c.work_days, startMinute: c.start_minute, endMinute: c.end_minute, isDefault: c.is_default, holidays: c.holidays })),
    };
  });
  app.patch('/api/v1/admin/sla/policies/:id', {
    schema: { tags, params: IdParams, body: Type.Object({ name: opt(Type.String({ minLength: 1, maxLength: 120 })), responseMinutes: opt(Type.Integer({ minimum: 1, maximum: 525600 })), resolutionMinutes: opt(Type.Integer({ minimum: 1, maximum: 525600 })), calendarId: opt(Uuid), pauseStatuses: opt(Type.Array(lit(['on_hold', 'awaiting_employee'] as const), { maxItems: 2 })), isActive: opt(Type.Boolean()) }, { additionalProperties: false }) },
  }, async (req) => {
    requireAdmin(req);
    // Existing tickets keep their policy snapshot; edits apply to SLAs started afterwards.
    await tx((db) => patchRow(db, req, 'sla_policies', (req.params as { id: string }).id, req.body as Record<string, unknown>, 'version = version + 1, updated_at = now()'));
    return { ok: true };
  });
  app.patch('/api/v1/admin/calendars/:id', {
    schema: { tags, params: IdParams, body: Type.Object({ name: opt(Type.String({ minLength: 1, maxLength: 120 })), timezone: opt(Type.String({ maxLength: 64 })), workDays: opt(Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, maxItems: 7, uniqueItems: true })), startMinute: opt(Type.Integer({ minimum: 0, maximum: 1439 })), endMinute: opt(Type.Integer({ minimum: 1, maximum: 1440 })) }, { additionalProperties: false }) },
  }, async (req) => {
    requireAdmin(req);
    const b = req.body as { timezone?: string };
    if (b.timezone && !isValidTimeZone(b.timezone)) throw badRequest('Unknown time zone.', { timezone: 'Choose a valid IANA time zone.' });
    await tx((db) => patchRow(db, req, 'business_calendars', (req.params as { id: string }).id, req.body as Record<string, unknown>));
    return { ok: true };
  });
  app.post('/api/v1/admin/calendars/:id/holidays', { schema: { tags, params: IdParams, body: Type.Object({ date: Type.String({ format: 'date' }), name: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false }) } }, async (req, reply) => {
    requireAdmin(req);
    const b = req.body as { date: string; name: string };
    const id = await tx(async (db) => {
      try {
        const { rows } = await db.query<{ id: string }>('INSERT INTO holidays (calendar_id, holiday_date, name) VALUES ($1, $2, $3) RETURNING id', [(req.params as { id: string }).id, b.date, b.name.trim()]);
        await audit(db, auditCtx(req), 'config.holidays.create', 'holiday', rows[0]!.id, undefined, b);
        return rows[0]!.id;
      } catch (err) {
        throw mapDbError(err);
      }
    });
    return reply.code(201).send({ id });
  });
  app.delete('/api/v1/admin/holidays/:id', { schema: { tags, params: IdParams } }, async (req) => {
    requireAdmin(req);
    await tx(async (db) => {
      const { rows } = await db.query('DELETE FROM holidays WHERE id = $1 RETURNING calendar_id, holiday_date, name', [(req.params as { id: string }).id]);
      if (!rows[0]) throw notFound('Holiday');
      await audit(db, auditCtx(req), 'config.holidays.delete', 'holiday', (req.params as { id: string }).id, rows[0]);
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ settings and templates
  app.get('/api/v1/admin/settings', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(SETTING_DEFAULTS) as Array<keyof SettingsMap>) out[k] = await getSetting(pool, k);
    return { settings: out, deployment: { ticketPrefix: config.ticketPrefix, publicBaseUrl: config.publicBaseUrl.toString(), emailEnabled: config.email.enabled } };
  });
  app.put('/api/v1/admin/settings/:key', { schema: { tags, params: Type.Object({ key: lit(['priority_matrix', 'workflow', 'attachments', 'display', 'retention'] as const) }), body: Type.Object({ value: Type.Unknown() }) } }, async (req) => {
    const admin = requireAdmin(req);
    const key = (req.params as { key: keyof SettingsMap }).key;
    const value = validateSetting(key, (req.body as { value: unknown }).value);
    await tx(async (db) => {
      const before = await getSetting(db, key);
      await db.query(`INSERT INTO system_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [key, JSON.stringify(value), admin.id]);
      await audit(db, auditCtx(req), 'config.settings.update', 'system_setting', key, before, value);
    });
    return { ok: true };
  });
  app.get('/api/v1/admin/templates', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const { rows } = await pool.query('SELECT code, subject, body, updated_at FROM notification_templates ORDER BY code');
    return { items: rows.map((r) => ({ code: r.code, subject: r.subject, body: r.body, updatedAt: r.updated_at })) };
  });
  app.put('/api/v1/admin/templates/:code', { schema: { tags, params: Type.Object({ code: Type.String({ pattern: '^[a-z_]{3,40}$' }) }), body: Type.Object({ subject: Type.String({ minLength: 1, maxLength: 200 }), body: Type.String({ minLength: 1, maxLength: 4000 }) }, { additionalProperties: false }) } }, async (req) => {
    const admin = requireAdmin(req);
    const code = (req.params as { code: string }).code;
    const b = req.body as { subject: string; body: string };
    await tx(async (db) => {
      const { rows } = await db.query('SELECT subject, body FROM notification_templates WHERE code = $1 FOR UPDATE', [code]);
      if (!rows[0]) throw notFound('Template');
      await db.query('UPDATE notification_templates SET subject = $2, body = $3, updated_by = $4, updated_at = now() WHERE code = $1', [code, b.subject, b.body, admin.id]);
      await audit(db, auditCtx(req), 'config.template.update', 'notification_template', code, rows[0], b);
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ approvals queue
  app.get('/api/v1/admin/approvals', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const { rows } = await pool.query(
      `SELECT a.id, a.state, a.routing_reason, a.due_at, a.created_at, u.display_name AS approver_name, t.id AS ticket_id, t.number, t.subject,
              rq.display_name AS requester_name, bf.display_name AS beneficiary_name
       FROM ticket_approvals a JOIN tickets t ON t.id = a.ticket_id LEFT JOIN users u ON u.id = a.approver_id
       JOIN users rq ON rq.id = t.requester_id JOIN users bf ON bf.id = t.beneficiary_id
       WHERE a.state = 'needs_approver' OR (a.state = 'pending' AND a.due_at < now()) ORDER BY a.created_at LIMIT 500`,
    );
    return { items: rows.map((r) => ({ id: r.id, state: r.state, routingReason: r.routing_reason, dueAt: r.due_at, createdAt: r.created_at, approverName: r.approver_name, ticket: { id: r.ticket_id, number: r.number, subject: r.subject, requesterName: r.requester_name, beneficiaryName: r.beneficiary_name } })) };
  });
  app.post('/api/v1/admin/approvals/:id/reassign', { schema: { tags, params: IdParams, body: Type.Object({ approverId: Uuid, reason: Type.String({ minLength: 1, maxLength: 2000 }) }, { additionalProperties: false }) } }, async (req) => {
    const b = req.body as { approverId: string; reason: string };
    await tx((db) => reassignApproval(db, requireAdmin(req), auditCtx(req), (req.params as { id: string }).id, b.approverId, b.reason));
    return { ok: true };
  });

  // ------------------------------------------------------------ audit, outbox, health
  app.get('/api/v1/admin/audit', { schema: { tags, querystring: Type.Object({ action: opt(Type.String({ maxLength: 80 })), entityType: opt(Type.String({ maxLength: 80 })), entityId: opt(Type.String({ maxLength: 80 })), actorId: opt(Uuid), from: opt(Type.String({ format: 'date' })), to: opt(Type.String({ format: 'date' })), page: opt(Type.Integer({ minimum: 1 })), pageSize: opt(Type.Integer({ minimum: 1, maximum: 200 })) }) } }, async (req) => {
    requireAdmin(req);
    const q = req.query as { action?: string; entityType?: string; entityId?: string; actorId?: string; from?: string; to?: string; page?: number; pageSize?: number };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 50;
    const { rows } = await pool.query(
      `SELECT l.event_id, l.action, l.entity_type, l.entity_id, l.before_data, l.after_data, l.client_ip, l.correlation_id, l.created_at, u.display_name AS actor_name, count(*) OVER () AS total
       FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
       WHERE ($1::text IS NULL OR l.action LIKE $1 || '%') AND ($2::text IS NULL OR l.entity_type = $2) AND ($3::text IS NULL OR l.entity_id = $3)
         AND ($4::uuid IS NULL OR l.actor_id = $4) AND ($5::date IS NULL OR l.created_at >= $5) AND ($6::date IS NULL OR l.created_at < $6::date + 1)
       ORDER BY l.id DESC LIMIT $7 OFFSET $8`,
      [q.action ?? null, q.entityType ?? null, q.entityId ?? null, q.actorId ?? null, q.from ?? null, q.to ?? null, pageSize, (page - 1) * pageSize],
    );
    return { items: rows.map((r) => ({ eventId: r.event_id, action: r.action, entityType: r.entity_type, entityId: r.entity_id, before: r.before_data, after: r.after_data, clientIp: r.client_ip, correlationId: r.correlation_id, createdAt: r.created_at, actorName: r.actor_name ?? 'System' })), total: Number(rows[0]?.total ?? 0), page, pageSize };
  });

  app.get('/api/v1/admin/outbox', { schema: { tags, querystring: Type.Object({ status: opt(lit(['pending', 'sending', 'sent', 'failed', 'skipped'] as const)) }) } }, async (req) => {
    requireAdmin(req);
    const status = (req.query as { status?: string }).status ?? 'failed';
    const { rows } = await pool.query(
      `SELECT o.id, o.template_code, o.status, o.attempts, o.last_error, o.next_attempt_at, o.created_at, o.sent_at, u.display_name AS recipient
       FROM notification_outbox o JOIN users u ON u.id = o.user_id WHERE o.status = $1 ORDER BY o.created_at DESC LIMIT 200`, [status]);
    const { rows: counts } = await pool.query(`SELECT status, count(*)::int AS n FROM notification_outbox GROUP BY status`);
    return { items: rows.map((r) => ({ id: r.id, template: r.template_code, status: r.status, attempts: r.attempts, lastError: r.last_error, nextAttemptAt: r.next_attempt_at, createdAt: r.created_at, sentAt: r.sent_at, recipient: r.recipient })), counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
  });
  app.post('/api/v1/admin/outbox/:id/retry', { schema: { tags, params: IdParams } }, async (req) => {
    requireAdmin(req);
    await tx(async (db) => {
      const r = await db.query(`UPDATE notification_outbox SET status = 'pending', attempts = 0, next_attempt_at = now(), locked_until = NULL WHERE id = $1 AND status IN ('failed', 'skipped')`, [(req.params as { id: string }).id]);
      if (!r.rowCount) throw notFound('Failed email');
      await audit(db, auditCtx(req), 'notification.retry', 'notification_outbox', (req.params as { id: string }).id);
    });
    return { ok: true };
  });

  app.get('/api/v1/admin/health', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    const started = Date.now();
    const { rows: db } = await pool.query<{ version: string; size: string }>(`SELECT version(), pg_size_pretty(pg_database_size(current_database())) AS size`);
    const dbMs = Date.now() - started;
    const { rows: migrations } = await pool.query('SELECT name, applied_at FROM schema_migrations ORDER BY name');
    let jobs: unknown[];
    try {
      jobs = (await pool.query(`SELECT name, state, count(*)::int AS n FROM pgboss.job WHERE created_on > now() - interval '1 day' GROUP BY 1, 2 ORDER BY 1, 2`)).rows;
    } catch {
      jobs = [];
    }
    const { rows: outbox } = await pool.query(`SELECT status, count(*)::int AS n FROM notification_outbox GROUP BY status`);
    const { rows: sessions } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM sessions WHERE revoked_at IS NULL AND expires_at > now()`);
    let version = 'unknown';
    try {
      version = (JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
    } catch {
      // package.json not shipped
    }
    return {
      application: { version, environment: config.env, uptimeSeconds: Math.round(process.uptime()), node: process.version },
      database: { ok: true, latencyMs: dbMs, server: db[0]?.version.split(',')[0], size: db[0]?.size, migrations },
      jobs, outbox, activeSessions: sessions[0]?.n ?? 0,
      email: { enabled: config.email.enabled },
    };
  });

  // ------------------------------------------------------------ branding administration
  app.get('/api/v1/admin/branding', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    return branding.adminView(pool);
  });
  app.put('/api/v1/admin/branding/draft', { schema: { tags, body: Type.Object({ config: Type.Unknown() }) } }, async (req) => {
    requireAdmin(req);
    return { config: await tx((db) => branding.saveDraft(db, auditCtx(req), (req.body as { config: unknown }).config)) };
  });
  app.post('/api/v1/admin/branding/validate', { schema: { tags, body: Type.Object({ config: Type.Unknown() }) } }, async (req) => {
    requireAdmin(req);
    return { config: branding.validateBranding((req.body as { config: unknown }).config) };
  });
  app.post('/api/v1/admin/branding/publish', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    return { version: await tx((db) => branding.publishDraft(db, auditCtx(req))) };
  });
  app.post('/api/v1/admin/branding/rollback', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    return { version: await tx((db) => branding.rollback(db, auditCtx(req))) };
  });
  app.post('/api/v1/admin/branding/reset', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    return { version: await tx((db) => branding.resetToDefaults(db, auditCtx(req))) };
  });
  app.delete('/api/v1/admin/branding/draft', { schema: { tags } }, async (req) => {
    requireAdmin(req);
    await tx(async (db) => {
      await db.query(`DELETE FROM branding_versions WHERE status = 'draft'`);
      await audit(db, auditCtx(req), 'branding.discard_draft', 'branding', null);
    });
    return { ok: true };
  });
  app.get('/api/v1/admin/branding/export', { schema: { tags } }, async (req, reply) => {
    requireAdmin(req);
    const data = await branding.exportBranding(pool, ctx.brandFiles);
    await audit(pool, auditCtx(req), 'branding.export', 'branding', null);
    reply.header('content-disposition', `attachment; filename="branding-export.json"`);
    return data;
  });
  app.post('/api/v1/admin/branding/import', { bodyLimit: 12 * 1024 * 1024, schema: { tags, body: Type.Object({ package: Type.Unknown() }) } }, async (req) => {
    requireAdmin(req);
    return { config: await tx((db) => branding.importBranding(db, ctx.brandFiles, auditCtx(req), (req.body as { package: unknown }).package)) };
  });
  app.post('/api/v1/admin/branding/assets', { schema: { tags, consumes: ['multipart/form-data'] } }, async (req, reply) => {
    requireAdmin(req);
    const file = await req.file({ limits: { fileSize: branding.MAX_BRAND_ASSET_BYTES + 1, files: 1 } });
    if (!file) throw badRequest('Choose an image.');
    const buf = await file.toBuffer();
    if (file.file.truncated) throw badRequest('Brand images must be 1 MiB or smaller.');
    const r = await tx((db) => branding.storeBrandAsset(db, ctx.brandFiles, auditCtx(req), buf, safeFileName(file.filename)));
    return reply.code(201).send({ id: r.id, url: `/api/v1/branding/assets/${r.id}` });
  });
}
