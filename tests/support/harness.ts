import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../src/server/app.js';
import { loadConfig, type AppConfig } from '../../src/server/config.js';
import { migrate } from '../../src/server/db/migrate.js';
import { createPool } from '../../src/server/db/pool.js';
import { createLogger } from '../../src/server/lib/logger.js';
import { ensureBranding } from '../../src/server/modules/branding.js';
import { startMockOidc, type MockOidc, type MockUser } from './mock-oidc.js';

export const TENANT = '11111111-2222-3333-4444-555555555555';
export const CLIENT_ID = 'absolute-desk-test-client';
export const CLIENT_SECRET = 'test-secret-not-real';

export function adminUrl(): string {
  const url = process.env.ABSOLUTE_DESK_TEST_DATABASE_URL;
  if (!url) throw new Error('ABSOLUTE_DESK_TEST_DATABASE_URL is not set (global setup did not run)');
  return url;
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `t_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const u = new URL(adminUrl());
  u.pathname = `/${name}`;
  return {
    url: u.toString(),
    drop: async () => {
      const c = new pg.Client({ connectionString: adminUrl() });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}

export interface Client {
  userId: string;
  csrf: string;
  cookie: string;
  req(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  json<T = Record<string, unknown>>(method: string, url: string, body?: unknown): Promise<T>;
}

export interface TestEnv {
  app: FastifyInstance;
  pool: pg.Pool;
  config: AppConfig;
  oidc: MockOidc;
  clock: { now: Date };
  login(user: MockUser | string, roles?: string[]): Promise<Client>;
  anon(): Client;
  sql<T extends pg.QueryResultRow = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

export function user(key: string, extra: Partial<MockUser> = {}): MockUser {
  return { oid: `00000000-0000-4000-8000-${key.padStart(12, '0').slice(-12)}`, name: `User ${key}`, email: `${key}@example.test`, ...extra };
}

export async function createTestEnv(opts: { bootstrapAdmin?: MockUser; env?: Record<string, string> } = {}): Promise<TestEnv> {
  const db = await createTestDatabase();
  const oidc = await startMockOidc({ tenantId: TENANT, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ad-test-'));
  const config = loadConfig({
    ABSOLUTE_DESK_ENV: 'test',
    ABSOLUTE_DESK_PUBLIC_BASE_URL: 'http://desk.test',
    ABSOLUTE_DESK_DATABASE_URL: db.url,
    ABSOLUTE_DESK_OIDC_TENANT_ID: TENANT,
    ABSOLUTE_DESK_OIDC_ISSUER: oidc.issuer,
    ABSOLUTE_DESK_OIDC_ALLOW_INSECURE_ISSUER: 'true',
    ABSOLUTE_DESK_OIDC_CLIENT_ID: CLIENT_ID,
    ABSOLUTE_DESK_OIDC_CLIENT_SECRET: CLIENT_SECRET,
    ABSOLUTE_DESK_DATA_DIR: dataDir,
    ABSOLUTE_DESK_BOOTSTRAP_ADMIN_OBJECT_IDS: opts.bootstrapAdmin?.oid ?? '',
    ABSOLUTE_DESK_API_DOCS: 'off',
    ...opts.env,
  });
  await migrate(db.url);
  const pool = createPool(db.url, 5);
  await ensureBranding(pool, null, () => {});
  const clock = { now: new Date('2026-03-02T05:00:00Z') }; // Monday 10:30 IST
  const app = await buildApp({ config, pool, log: createLogger(config), now: () => clock.now, webRoot: null });

  const makeClient = (userId: string, cookie: string, csrf: string): Client => {
    const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
      app.inject({
        method: method as 'GET',
        url,
        headers: { ...(cookie ? { cookie } : {}), ...(csrf && method !== 'GET' ? { 'x-csrf-token': csrf } : {}), ...headers },
        ...(body !== undefined ? (typeof body === 'string' || Buffer.isBuffer(body) ? { payload: body } : { payload: body as object }) : {}),
      });
    return {
      userId, csrf, cookie, req,
      json: async <T,>(method: string, url: string, body?: unknown) => {
        const r = await req(method, url, body);
        if (r.statusCode >= 400) throw Object.assign(new Error(`${method} ${url} -> ${r.statusCode}: ${r.body}`), { status: r.statusCode, body: r.json() });
        return (r.body ? r.json() : {}) as T;
      },
    };
  };

  const env: TestEnv = {
    app, pool, config, oidc, clock,
    sql: async (text, params) => (await pool.query(text, params)).rows,
    anon: () => makeClient('', '', ''),
    async login(u, roles = []) {
      const mu = typeof u === 'string' ? user(u) : u;
      const start = await app.inject({ method: 'GET', url: '/auth/login' });
      if (start.statusCode !== 302) throw new Error(`login start failed: ${start.statusCode} ${start.body}`);
      oidc.setNextUser(mu);
      const authz = await fetch(start.headers.location as string, { redirect: 'manual' });
      const cb = new URL(authz.headers.get('location')!);
      const done = await app.inject({ method: 'GET', url: `${cb.pathname}${cb.search}` });
      const setCookie = done.headers['set-cookie'];
      const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      if (!raw) throw new Error(`login failed: ${done.statusCode} ${done.headers.location}`);
      const cookie = raw.split(';')[0]!;
      const { rows } = await pool.query<{ id: string }>('SELECT id FROM users WHERE object_id = $1', [mu.oid]);
      const userId = rows[0]!.id;
      for (const r of roles) await pool.query(`INSERT INTO user_roles (user_id, role_code) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, r]);
      const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
      return makeClient(userId, cookie, (me.json() as { csrfToken: string }).csrfToken);
    },
    async close() {
      await app.close();
      await pool.end();
      await oidc.close();
      await db.drop();
    },
  };
  return env;
}

export async function teamId(env: TestEnv, name: string): Promise<string> {
  return (await env.sql<{ id: string }>('SELECT id FROM support_teams WHERE name = $1', [name]))[0]!.id;
}

export async function addToTeam(env: TestEnv, userId: string, team: string, lead = false): Promise<void> {
  await env.sql('INSERT INTO support_team_members (team_id, user_id, is_lead) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [await teamId(env, team), userId, lead]);
}

export async function categoryId(env: TestEnv, name: string, parent?: string): Promise<string> {
  const rows = parent
    ? await env.sql<{ id: string }>('SELECT c.id FROM ticket_categories c JOIN ticket_categories p ON p.id = c.parent_id WHERE c.name = $1 AND p.name = $2', [name, parent])
    : await env.sql<{ id: string }>('SELECT id FROM ticket_categories WHERE name = $1 AND parent_id IS NULL', [name]);
  return rows[0]!.id;
}

export async function serviceId(env: TestEnv, name: string): Promise<string> {
  return (await env.sql<{ id: string }>('SELECT id FROM service_catalog WHERE name = $1', [name]))[0]!.id;
}
