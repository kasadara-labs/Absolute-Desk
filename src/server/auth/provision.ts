import type { Queryable } from '../db/pool.js';
import { audit, type AuditContext } from '../lib/audit.js';
import type { IdentityClaims } from './oidc.js';

/**
 * Just-in-time provisioning keyed by (tenant_id, object_id), never by email.
 * New users get the Employee role only. Configured bootstrap object IDs receive Administrator.
 */
export async function provisionUser(db: Queryable, claims: IdentityClaims, bootstrapAdmins: readonly string[], ctx: AuditContext): Promise<{ id: string; isActive: boolean; created: boolean }> {
  const { rows } = await db.query<{ id: string; is_active: boolean; created: boolean }>(
    `INSERT INTO users (tenant_id, object_id, display_name, email, last_login_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (tenant_id, object_id) DO UPDATE
       SET display_name = EXCLUDED.display_name, email = coalesce(EXCLUDED.email, users.email),
           last_login_at = CASE WHEN users.is_active THEN now() ELSE users.last_login_at END, updated_at = now()
     RETURNING id, is_active, (xmax = 0) AS created`,
    [claims.tenantId, claims.objectId, claims.displayName, claims.email],
  );
  const u = rows[0]!;
  await db.query(`INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'employee') ON CONFLICT DO NOTHING`, [u.id]);
  if (u.created) await audit(db, { ...ctx, actorId: u.id }, 'user.provision', 'user', u.id, undefined, { displayName: claims.displayName });
  if (u.is_active && bootstrapAdmins.some((o) => o.toLowerCase() === claims.objectId.toLowerCase())) {
    const r = await db.query(`INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [u.id]);
    if (r.rowCount) await audit(db, { ...ctx, actorId: u.id }, 'role.bootstrap_grant', 'user', u.id, undefined, { role: 'admin', source: 'deployment configuration' });
  }
  return { id: u.id, isActive: u.is_active, created: u.created };
}
