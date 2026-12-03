/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed API payloads in tests */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTx } from '../../src/server/db/pool.js';
import { runHousekeeping, runSlaScan } from '../../src/server/jobs/worker.js';
import { remindOverdueApprovals } from '../../src/server/modules/approvals.js';
import { dispatchOutbox, type MailSender } from '../../src/server/modules/email.js';
import { autoCloseResolved } from '../../src/server/modules/tickets.js';
import { addToTeam, categoryId, createTestEnv, serviceId, user, type Client, type TestEnv } from '../support/harness.js';

let env: TestEnv;
let emp: Client;
let agent: Client;
let mgr: Client;
let lead: Client;
let hardware: string;

beforeAll(async () => {
  env = await createTestEnv({ env: { ABSOLUTE_DESK_EMAIL_ENABLED: 'true', ABSOLUTE_DESK_SMTP_HOST: 'smtp.invalid', ABSOLUTE_DESK_SMTP_FROM: 'desk@example.test' } });
  emp = await env.login(user('e1'));
  mgr = await env.login(user('m1'), ['manager']);
  agent = await env.login(user('g1'), ['agent']);
  lead = await env.login(user('l1'), ['agent']);
  await addToTeam(env, agent.userId, 'Infrastructure');
  await addToTeam(env, lead.userId, 'Infrastructure', true);
  await env.sql('UPDATE users SET manager_id = $1 WHERE id = $2', [mgr.userId, emp.userId]);
  hardware = await categoryId(env, 'Hardware');
});
afterAll(async () => env.close());

const create = (urgency = 'low') => emp.json<{ id: string }>('POST', '/api/v1/tickets', { type: 'incident', subject: 'Monitor flicker', description: 'x', categoryId: hardware, impact: 'individual', urgency });
const sla = async (id: string) => (await env.sql<Record<string, any>>('SELECT * FROM ticket_sla WHERE ticket_id = $1', [id]))[0]!;

describe('SLA tracking', () => {
  it('pauses resolution time on hold, resumes with the remaining budget, and keeps breaches across reopen', async () => {
    env.clock.now = new Date('2026-03-02T04:30:00Z'); // Mon 10:00 IST
    const t = await create(); // P4: 480 / 2700
    let s = await sla(t.id);
    expect(s.response_due_at.toISOString()).toBe('2026-03-02T12:30:00.000Z'); // 8 business hours later = Mon 18:00 IST (close)
    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, {});
    env.clock.now = new Date('2026-03-02T06:30:00Z'); // +120 business minutes
    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'hold', reason: 'Vendor' });
    s = await sla(t.id);
    expect(Number(s.resolution_consumed_minutes)).toBe(120);
    expect(s.running_since).toBeNull();
    env.clock.now = new Date('2026-03-04T04:30:00Z'); // two days later, still paused
    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resume' });
    s = await sla(t.id);
    expect(Number(s.resolution_consumed_minutes)).toBe(120);
    // remaining 2580 minutes from Wed 10:00 IST
    const segs = await env.sql('SELECT kind, ended_at FROM ticket_sla_segments WHERE ticket_id = $1', [t.id]);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.ended_at).not.toBeNull();

    // First response is not paused: it breaches on the scan.
    const events = await runSlaScan(env.pool, new Date('2026-03-04T05:00:00Z'));
    expect(events).toBeGreaterThan(0);
    s = await sla(t.id);
    expect(s.response_breached_at).not.toBeNull();
    const again = await runSlaScan(env.pool, new Date('2026-03-04T05:01:00Z'));
    const dup = await env.sql(`SELECT count(*)::int AS n FROM notifications WHERE ticket_id = $1 AND kind = 'sla_breach'`, [t.id]);
    expect(again).toBe(0);
    expect(dup[0]!.n).toBeGreaterThan(0);
    const leadNotes = await env.sql(`SELECT 1 FROM notifications WHERE ticket_id = $1 AND user_id = $2 AND kind = 'sla_breach'`, [t.id, lead.userId]);
    expect(leadNotes.length).toBe(1);

    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resolve', resolutionSummary: 'Swapped cable' });
    s = await sla(t.id);
    expect(s.stopped_at).not.toBeNull();
    await emp.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'reopen', reason: 'Back again' });
    s = await sla(t.id);
    expect(s.stopped_at).toBeNull();
    expect(s.running_since).not.toBeNull();
    expect(s.response_breached_at).not.toBeNull();
  });

  it('warns at the configured threshold once', async () => {
    env.clock.now = new Date('2026-03-02T04:30:00Z');
    const t = await create('high'); // P2: 60 / 480
    const s = await sla(t.id);
    const warnAt = new Date(s.response_warn_at);
    expect(warnAt.toISOString()).toBe('2026-03-02T05:18:00.000Z'); // 48 minutes = 80%
    await runSlaScan(env.pool, new Date('2026-03-02T05:20:00Z'));
    await runSlaScan(env.pool, new Date('2026-03-02T05:21:00Z'));
    const n = await env.sql<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE ticket_id = $1 AND kind = 'sla_warning'`, [t.id]);
    expect(n[0]!.n).toBe(2); // two team members, one notification each, not duplicated
  });
});

describe('background jobs', () => {
  it('auto-closes resolved tickets after the configured period', async () => {
    env.clock.now = new Date('2026-03-02T04:30:00Z');
    const t = await create();
    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, {});
    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resolve', resolutionSummary: 'Fixed' });
    expect(await withTx(env.pool, (db) => autoCloseResolved(db, new Date('2026-03-05T04:30:00Z')))).toBe(0);
    expect(await withTx(env.pool, (db) => autoCloseResolved(db, new Date('2026-03-08T04:30:00Z')))).toBeGreaterThanOrEqual(1);
    const d = await emp.json<{ status: string }>('GET', `/api/v1/tickets/${t.id}`);
    expect(d.status).toBe('closed');
  });

  it('reminds overdue approvers once per interval', async () => {
    const svc = await serviceId(env, 'VPN access');
    await emp.json('POST', '/api/v1/tickets', { serviceId: svc, subject: 'VPN please', description: 'x' });
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect(await withTx(env.pool, (db) => remindOverdueApprovals(db, later))).toBe(1);
    expect(await withTx(env.pool, (db) => remindOverdueApprovals(db, new Date(later.getTime() + 60_000)))).toBe(0);
  });

  it('keeps ticket updates when SMTP fails, retries with backoff, and supports manual retry', async () => {
    const before = await env.sql<{ n: number }>(`SELECT count(*)::int AS n FROM notification_outbox WHERE status = 'pending'`);
    expect(before[0]!.n).toBeGreaterThan(0);
    const failing: MailSender = { send: async () => { throw new Error('connect ECONNREFUSED'); } };
    const r = await dispatchOutbox(env.pool, env.config, failing, new Date(Date.now() + 1000), 500);
    expect(r.failed).toBeGreaterThan(0);
    const after = await env.sql<{ status: string; attempts: number }>(`SELECT status, attempts FROM notification_outbox LIMIT 1`);
    expect(after[0]!.status).toBe('pending');
    expect(after[0]!.attempts).toBe(1);

    const sent: string[] = [];
    const ok: MailSender = { send: async (m) => { sent.push(`${m.to}|${m.subject}`); } };
    const r2 = await dispatchOutbox(env.pool, env.config, ok, new Date(Date.now() + 3 * 3600_000), 500);
    expect(r2.sent).toBeGreaterThan(0);
    expect(sent.every((s) => !s.includes('Monitor flicker'))).toBe(true); // no ticket content in email subjects
    const r3 = await dispatchOutbox(env.pool, env.config, ok, new Date(Date.now() + 4 * 3600_000), 500);
    expect(r3.sent).toBe(0); // nothing re-sent

    await env.sql(`UPDATE notification_outbox SET status = 'failed' WHERE id = (SELECT id FROM notification_outbox LIMIT 1)`);
    const admin = await env.login(user('ad'), ['admin']);
    const failed = await admin.json<{ items: Array<{ id: string }> }>('GET', '/api/v1/admin/outbox?status=failed');
    await admin.json('POST', `/api/v1/admin/outbox/${failed.items[0]!.id}/retry`);
    const pending = await env.sql(`SELECT status FROM notification_outbox WHERE id = $1`, [failed.items[0]!.id]);
    expect(pending[0]!.status).toBe('pending');
  });

  it('cleans up expired sessions and login transactions', async () => {
    await env.sql(`INSERT INTO login_transactions (state, nonce, code_verifier, created_at) VALUES ('old', 'n', 'v', now() - interval '1 hour')`);
    const r = await runHousekeeping(env.pool, new Date());
    expect(r.logins).toBeGreaterThanOrEqual(1);
  });
});

describe('notifications', () => {
  it('provides an in-app notification center with unread counts', async () => {
    const c = await agent.json<{ count: number }>('GET', '/api/v1/notifications/unread-count');
    expect(c.count).toBeGreaterThan(0);
    const list = await agent.json<{ items: Array<{ id: string; read: boolean; link: string }> }>('GET', '/api/v1/notifications?unread=true');
    expect(list.items[0]!.link).toMatch(/^\/tickets\//);
    await agent.json('POST', `/api/v1/notifications/${list.items[0]!.id}/read`, { read: true });
    await agent.json('POST', '/api/v1/notifications/read-all');
    expect((await agent.json<{ count: number }>('GET', '/api/v1/notifications/unread-count')).count).toBe(0);
  });
});
