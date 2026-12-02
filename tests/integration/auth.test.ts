import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEnv, TENANT, user, type TestEnv } from '../support/harness.js';

let env: TestEnv;
const admin = user('a1', { name: 'Ada Admin' });

beforeAll(async () => {
  env = await createTestEnv({ bootstrapAdmin: admin });
});
afterAll(async () => env.close());

async function attempt(u: Parameters<TestEnv['oidc']['setNextUser']>[0]) {
  const start = await env.app.inject({ method: 'GET', url: '/auth/login?returnTo=/tickets' });
  env.oidc.setNextUser(u);
  const authz = await fetch(start.headers.location as string, { redirect: 'manual' });
  const cb = new URL(authz.headers.get('location')!);
  return env.app.inject({ method: 'GET', url: `${cb.pathname}${cb.search}` });
}

describe('authentication', () => {
  it('provisions an eligible tenant user with the Employee role and honours returnTo', async () => {
    const r = await attempt(user('e1'));
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/tickets');
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const roles = await env.sql<{ role_code: string }>(`SELECT r.role_code FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.object_id = $1`, [user('e1').oid]);
    expect(roles.map((x) => x.role_code)).toEqual(['employee']);
  });

  it('rejects a user from another tenant', async () => {
    const r = await attempt(user('x1', { tid: '99999999-2222-3333-4444-555555555555' }));
    expect(r.headers.location).toBe('/signed-out?reason=wrong_tenant');
    expect(r.headers['set-cookie']).toBeUndefined();
  });

  it('rejects guests by default', async () => {
    const r = await attempt(user('g1', { acct: 1 }));
    expect(r.headers.location).toBe('/signed-out?reason=guest');
  });

  for (const mode of ['expired', 'bad_nonce', 'wrong_audience', 'bad_signature'] as const) {
    it(`rejects tokens with ${mode}`, async () => {
      env.oidc.setTamper(mode);
      try {
        const r = await attempt(user('t1'));
        expect(r.headers.location).toMatch(/^\/signed-out\?reason=/);
        expect(r.headers['set-cookie']).toBeUndefined();
      } finally {
        env.oidc.setTamper('none');
      }
    });
  }

  it('rejects an unknown or replayed state', async () => {
    const r = await env.app.inject({ method: 'GET', url: '/auth/callback?code=abc&state=forged' });
    expect(r.headers.location).toBe('/signed-out?reason=expired');
  });

  it('ignores open-redirect returnTo values', async () => {
    const start = await env.app.inject({ method: 'GET', url: '/auth/login?returnTo=//evil.example/x' });
    env.oidc.setNextUser(user('e2'));
    const authz = await fetch(start.headers.location as string, { redirect: 'manual' });
    const cb = new URL(authz.headers.get('location')!);
    const r = await env.app.inject({ method: 'GET', url: `${cb.pathname}${cb.search}` });
    expect(r.headers.location).toBe('/');
  });

  it('grants Administrator only to the configured bootstrap object ID', async () => {
    const a = await env.login(admin);
    const me = await a.json<{ user: { roles: string[] } }>('GET', '/api/v1/me');
    expect(me.user.roles).toContain('admin');
    const e = await env.login('e3');
    const me2 = await e.json<{ user: { roles: string[] } }>('GET', '/api/v1/me');
    expect(me2.user.roles).not.toContain('admin');
  });

  it('requires a session for API calls and a CSRF token for mutations', async () => {
    expect((await env.anon().req('GET', '/api/v1/tickets')).statusCode).toBe(401);
    const e = await env.login('e4');
    const noCsrf = await env.app.inject({ method: 'POST', url: '/api/v1/notifications/read-all', headers: { cookie: e.cookie } });
    expect(noCsrf.statusCode).toBe(403);
    const crossOrigin = await e.req('POST', '/api/v1/notifications/read-all', undefined, { origin: 'https://evil.example' });
    expect(crossOrigin.statusCode).toBe(403);
    expect((await e.req('POST', '/api/v1/notifications/read-all')).statusCode).toBe(200);
  });

  it('logs out and revokes the session', async () => {
    const e = await env.login('e5');
    const r = await e.req('POST', '/api/v1/auth/logout');
    expect(r.statusCode).toBe(200);
    expect((r.json() as { logoutUrl: string }).logoutUrl).toContain('/oauth2/v2.0/logout');
    expect((await e.req('GET', '/api/v1/tickets')).statusCode).toBe(401);
  });

  it('blocks inactive users and revokes sessions on deactivation', async () => {
    const a = await env.login(admin);
    const e = await env.login('e6');
    await a.json('PATCH', `/api/v1/admin/users/${e.userId}`, { isActive: false });
    expect((await e.req('GET', '/api/v1/tickets')).statusCode).toBe(401);
    const r = await attempt(user('e6'));
    expect(r.headers.location).toBe('/signed-out?reason=inactive');
  });

  it('audits role changes and prevents removing the last administrator', async () => {
    const a = await env.login(admin);
    const e = await env.login('e7');
    await a.json('PUT', `/api/v1/admin/users/${e.userId}/roles`, { roles: ['agent'] });
    const audit = await env.sql(`SELECT action FROM audit_logs WHERE entity_id = $1 AND action = 'role.change'`, [e.userId]);
    expect(audit).toHaveLength(1);
    const self = await a.req('PUT', `/api/v1/admin/users/${a.userId}/roles`, { roles: [] });
    expect(self.statusCode).toBe(400);
    expect((await e.req('GET', '/api/v1/admin/users')).statusCode).toBe(403);
  });

  it('keeps the audit log append-only', async () => {
    await expect(env.pool.query('UPDATE audit_logs SET action = $1', ['x'])).rejects.toThrow(/append-only/);
    await expect(env.pool.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
    expect(TENANT).toBeTruthy();
  });
});
