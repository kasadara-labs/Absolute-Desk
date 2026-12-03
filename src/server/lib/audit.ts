import type { Queryable } from '../db/pool.js';

export interface AuditContext {
  actorId: string | null;
  ip: string | null;
  correlationId: string | null;
}

const SENSITIVE_KEYS = /secret|password|token|verifier|cookie|authorization/i;

/** Removes credential-like keys recursively so audit rows never store secrets. */
export function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 6) return value ?? null;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => sanitizeForAudit(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.test(k) ? '[redacted]' : sanitizeForAudit(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) return `${value.slice(0, 2000)}...`;
  return value;
}

export async function audit(
  db: Queryable,
  ctx: AuditContext,
  action: string,
  entityType: string,
  entityId: string | null,
  before?: unknown,
  after?: unknown,
): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, before_data, after_data, client_ip, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      ctx.actorId,
      action,
      entityType,
      entityId,
      before === undefined ? null : JSON.stringify(sanitizeForAudit(before)),
      after === undefined ? null : JSON.stringify(sanitizeForAudit(after)),
      ctx.ip,
      ctx.correlationId,
    ],
  );
}
