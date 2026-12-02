import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { Queryable } from '../db/pool.js';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');

export interface SessionRow {
  user_id: string;
  csrf_token: string;
  expires_at: Date;
  last_seen_at: Date;
}

export async function createSession(
  db: Queryable,
  userId: string,
  absoluteHours: number,
  meta: { ip: string | null; userAgent: string | null },
): Promise<{ token: string; csrfToken: string }> {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  await db.query(
    `INSERT INTO sessions (id_hash, user_id, csrf_token, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5, $6)`,
    [hashToken(token), userId, csrfToken, absoluteHours, meta.ip, meta.userAgent?.slice(0, 300) ?? null],
  );
  return { token, csrfToken };
}

/** Returns the live session or null when missing, expired, idle-expired or revoked. */
export async function loadSession(pool: pg.Pool, token: string, idleMinutes: number): Promise<SessionRow | null> {
  const { rows } = await pool.query<SessionRow>(
    `SELECT user_id, csrf_token, expires_at, last_seen_at FROM sessions
     WHERE id_hash = $1 AND revoked_at IS NULL AND expires_at > now()
       AND last_seen_at > now() - make_interval(mins => $2)`,
    [hashToken(token), idleMinutes],
  );
  const s = rows[0];
  if (!s) return null;
  if (Date.now() - s.last_seen_at.getTime() > 60_000) {
    await pool.query('UPDATE sessions SET last_seen_at = now() WHERE id_hash = $1', [hashToken(token)]);
  }
  return s;
}

export async function revokeSession(db: Queryable, token: string): Promise<void> {
  await db.query('UPDATE sessions SET revoked_at = now() WHERE id_hash = $1 AND revoked_at IS NULL', [hashToken(token)]);
}

export async function revokeUserSessions(db: Queryable, userId: string): Promise<number> {
  const r = await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  return r.rowCount ?? 0;
}
