import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import { type AppContext, auditCtx, requireActor } from '../app.js';
import { OidcRejection } from '../auth/oidc.js';
import { provisionUser } from '../auth/provision.js';
import { createSession, revokeSession } from '../auth/sessions.js';
import { withTx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { isValidTimeZone } from '../lib/business-time.js';
import { badRequest } from '../lib/errors.js';

export function safeReturnTo(v: unknown): string {
  if (typeof v !== 'string' || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\') || v.length > 500 || /[\r\n]/.test(v)) return '/';
  if (v.startsWith('/auth/')) return '/';
  return v;
}

export async function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { config, pool, oidc } = ctx;
  const cookieOpts = {
    httpOnly: true,
    secure: config.session.secureCookie,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: config.session.absoluteHours * 3600,
  };

  app.get('/auth/login', { config: { public: true, rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } }, schema: { hide: true, querystring: Type.Object({ returnTo: Type.Optional(Type.String({ maxLength: 500 })) }) } }, async (req, reply) => {
    const { returnTo } = req.query as { returnTo?: string };
    try {
      const login = await oidc.beginLogin();
      await pool.query('INSERT INTO login_transactions (state, nonce, code_verifier, return_to) VALUES ($1, $2, $3, $4)', [login.state, login.nonce, login.codeVerifier, safeReturnTo(returnTo)]);
      return reply.redirect(login.url, 302);
    } catch (err) {
      req.log.error({ err: { message: (err as Error).message } }, 'identity provider unavailable');
      return reply.redirect('/signed-out?reason=idp_unavailable', 302);
    }
  });

  app.get('/auth/callback', { config: { public: true, rateLimit: { max: config.authRateLimitPerMinute, timeWindow: '1 minute' } }, schema: { hide: true } }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    if (q.error) {
      await audit(pool, auditCtx(req), 'auth.login_failed', 'session', null, undefined, { reason: 'idp_error', error: String(q.error).slice(0, 100) });
      return reply.redirect('/signed-out?reason=denied', 302);
    }
    const state = typeof q.state === 'string' ? q.state : '';
    // Single-use transaction, valid for 10 minutes.
    const { rows } = await pool.query<{ nonce: string; code_verifier: string; return_to: string }>(
      `DELETE FROM login_transactions WHERE state = $1 AND created_at > now() - interval '10 minutes' RETURNING nonce, code_verifier, return_to`,
      [state],
    );
    const tx = rows[0];
    if (!tx) {
      await audit(pool, auditCtx(req), 'auth.login_failed', 'session', null, undefined, { reason: 'invalid_state' });
      return reply.redirect('/signed-out?reason=expired', 302);
    }
    try {
      const callbackUrl = new URL(req.url, config.publicBaseUrl);
      const claims = await oidc.completeLogin(callbackUrl, { state, nonce: tx.nonce, codeVerifier: tx.code_verifier });
      const result = await withTx(pool, async (db) => {
        const user = await provisionUser(db, claims, config.bootstrapAdminObjectIds, auditCtx(req));
        if (!user.isActive) {
          await audit(db, { ...auditCtx(req), actorId: user.id }, 'auth.login_rejected', 'user', user.id, undefined, { reason: 'inactive' });
          return null;
        }
        const s = await createSession(db, user.id, config.session.absoluteHours, { ip: req.ip, userAgent: req.headers['user-agent'] ?? null });
        await audit(db, { ...auditCtx(req), actorId: user.id }, 'auth.login', 'user', user.id);
        return s;
      });
      if (!result) return reply.redirect('/signed-out?reason=inactive', 302);
      reply.setCookie(config.session.cookieName, result.token, cookieOpts);
      return reply.redirect(safeReturnTo(tx.return_to), 302);
    } catch (err) {
      const reason = err instanceof OidcRejection ? err.reason : 'invalid_response';
      await audit(pool, auditCtx(req), 'auth.login_failed', 'session', null, undefined, { reason });
      req.log.warn({ reason, err: { message: (err as Error).message } }, 'sign-in rejected');
      return reply.redirect(`/signed-out?reason=${reason}`, 302);
    }
  });

  app.post('/api/v1/auth/logout', { config: { public: true }, schema: { tags: ['auth'], summary: 'Sign out' } }, async (req, reply) => {
    if (req.sessionToken) {
      await revokeSession(pool, req.sessionToken);
      await audit(pool, auditCtx(req), 'auth.logout', 'user', req.actor?.id ?? null);
    }
    reply.clearCookie(config.session.cookieName, { path: '/', secure: config.session.secureCookie, httpOnly: true, sameSite: 'lax' });
    return { logoutUrl: await oidc.logoutUrl() };
  });

  app.get('/api/v1/me', { config: { public: true }, schema: { tags: ['auth'], summary: 'Current user and CSRF token' } }, async (req) => {
    const a = req.actor;
    if (!a) return { authenticated: false };
    const { rows } = await pool.query(
      `SELECT u.employee_id, u.designation, d.name AS department, l.name AS location, m.display_name AS manager_name, u.last_login_at,
              coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'isLead', tm.is_lead)) FILTER (WHERE t.id IS NOT NULL), '[]') AS teams
       FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN locations l ON l.id = u.location_id
       LEFT JOIN users m ON m.id = u.manager_id
       LEFT JOIN support_team_members tm ON tm.user_id = u.id LEFT JOIN support_teams t ON t.id = tm.team_id AND t.is_active
       WHERE u.id = $1 GROUP BY u.id, d.name, l.name, m.display_name`,
      [a.id],
    );
    const p = rows[0] ?? {};
    const display = (await pool.query<{ value: { defaultTimezone: string } }>(`SELECT value FROM system_settings WHERE key = 'display'`)).rows[0]?.value;
    return {
      authenticated: true,
      csrfToken: req.csrfToken,
      user: {
        id: a.id, displayName: a.displayName, email: a.email, roles: [...a.roles], employeeId: p.employee_id ?? null, designation: p.designation ?? null,
        department: p.department ?? null, location: p.location ?? null, managerName: p.manager_name ?? null,
        timezone: a.timezone ?? display?.defaultTimezone ?? 'Asia/Kolkata', themePreference: a.themePreference, teams: p.teams ?? [],
      },
    };
  });

  app.patch('/api/v1/me/preferences', {
    schema: { tags: ['auth'], body: Type.Object({ timezone: Type.Optional(Type.Union([Type.String({ maxLength: 64 }), Type.Null()])), themePreference: Type.Optional(Type.Union([Type.Literal('system'), Type.Literal('light'), Type.Literal('dark')])) }, { additionalProperties: false }) },
  }, async (req) => {
    const a = requireActor(req);
    const body = req.body as { timezone?: string | null; themePreference?: string };
    if (body.timezone && !isValidTimeZone(body.timezone)) throw badRequest('Unknown time zone.', { timezone: 'Choose a valid time zone.' });
    await pool.query(
      `UPDATE users SET timezone = CASE WHEN $2::boolean THEN $3 ELSE timezone END, theme_preference = coalesce($4, theme_preference), updated_at = now() WHERE id = $1`,
      [a.id, body.timezone !== undefined, body.timezone ?? null, body.themePreference ?? null],
    );
    return { ok: true };
  });
}
