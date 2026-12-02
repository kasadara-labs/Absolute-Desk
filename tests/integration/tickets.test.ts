/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed API payloads in tests */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addToTeam, categoryId, createTestEnv, serviceId, user, type Client, type TestEnv } from '../support/harness.js';

let env: TestEnv;
let emp: Client;
let other: Client;
let agent: Client;
let outsider: Client;
let mgr: Client;
let admin: Client;
let hardware: string;
let laptop: string;

beforeAll(async () => {
  const a = user('ad', { name: 'Admin' });
  env = await createTestEnv({ bootstrapAdmin: a });
  admin = await env.login(a);
  mgr = await env.login(user('m1', { name: 'Mona Manager' }), ['manager']);
  emp = await env.login(user('e1', { name: 'Eve Employee' }));
  other = await env.login(user('e2', { name: 'Olly Other' }));
  agent = await env.login(user('g1', { name: 'Gina Agent' }), ['agent']);
  outsider = await env.login(user('g2', { name: 'Otto Agent' }), ['agent']);
  await addToTeam(env, agent.userId, 'Infrastructure');
  await addToTeam(env, outsider.userId, 'Application Support');
  await env.sql('UPDATE users SET manager_id = $1 WHERE id = $2', [mgr.userId, emp.userId]);
  hardware = await categoryId(env, 'Hardware');
  laptop = await categoryId(env, 'Laptop', 'Hardware');
});
afterAll(async () => env.close());

async function createIncident(c: Client, extra: Record<string, unknown> = {}) {
  return c.json<{ id: string; number: string; status: string }>('POST', '/api/v1/tickets', {
    type: 'incident', subject: 'Laptop will not boot', description: 'Black screen after update.', categoryId: hardware, subcategoryId: laptop,
    impact: 'individual', urgency: 'high', ...extra,
  });
}

const detail = (c: Client, id: string) => c.json<Record<string, any>>('GET', `/api/v1/tickets/${id}`);

describe('ticket lifecycle', () => {
  it('runs create -> claim -> respond -> resolve -> reopen -> resolve -> accept with timeline, audit and SLA', async () => {
    const t = await createIncident(emp);
    expect(t.number).toMatch(/^IT-2026-\d{5}$/);
    expect(t.status).toBe('open');
    let d = await detail(emp, t.id);
    expect(d.priority).toBe('P2');
    expect(d.team.name).toBe('Infrastructure');
    expect(d.sla.responseDueAt).toBeTruthy();

    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, { version: d.version });
    d = await detail(agent, t.id);
    expect(d.status).toBe('assigned');
    expect(d.assignee.id).toBe(agent.userId);

    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'start' });
    await agent.json('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'Internal: suspect disk.', internal: true });
    d = await detail(agent, t.id);
    expect(d.firstResponseAt).toBeNull();
    await agent.json('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'Please bring the laptop to the desk.' });
    d = await detail(agent, t.id);
    expect(d.firstResponseAt).not.toBeNull();
    expect(d.sla.firstResponseAt).not.toBeNull();

    const tl = await emp.json<{ comments: Array<{ body: string; isInternal: boolean }> }>('GET', `/api/v1/tickets/${t.id}/timeline`);
    expect(tl.comments.map((c) => c.body)).toEqual(['Please bring the laptop to the desk.']);

    const noSummary = await agent.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resolve' });
    expect(noSummary.statusCode).toBe(400);
    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resolve', resolutionSummary: 'Replaced SSD.' });
    expect((await detail(emp, t.id)).status).toBe('resolved');

    const noReason = await emp.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'reopen' });
    expect(noReason.statusCode).toBe(400);
    await emp.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'reopen', reason: 'Still black screen.' });
    d = await detail(agent, t.id);
    expect(d.status).toBe('reopened');
    expect(d.reopenCount).toBe(1);
    expect(d.sla.stopped).toBe(false);

    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resolve', resolutionSummary: 'Reinstalled OS.' });
    await emp.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'accept' });
    d = await detail(emp, t.id);
    expect(d.status).toBe('closed');
    expect(d.permissions.actions).toContain('feedback');

    await emp.json('PUT', `/api/v1/tickets/${t.id}/feedback`, { rating: 4, comment: 'Thanks' });
    expect((await agent.req('PUT', `/api/v1/tickets/${t.id}/feedback`, { rating: 1 })).statusCode).toBe(403);

    const events = await env.sql<{ event: string }>('SELECT event FROM ticket_history WHERE ticket_id = $1 ORDER BY id', [t.id]);
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['created', 'claimed', 'status_start', 'status_resolve', 'status_reopen', 'previous_resolution', 'status_accept', 'feedback_given']));
    const audits = await env.sql<{ action: string }>('SELECT action FROM audit_logs WHERE entity_id = $1', [t.id]);
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['ticket.create', 'ticket.claim', 'ticket.resolve', 'ticket.reopen', 'ticket.accept']));
  });

  it('allocates unique numbers under concurrent creation', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => createIncident(i % 2 ? emp : other, { subject: `Concurrent ${i}` })));
    expect(new Set(results.map((r) => r.number)).size).toBe(12);
  });

  it('lets only one of two concurrent claims win', async () => {
    const t = await createIncident(emp);
    const agent2 = await env.login(user('g3', { name: 'Gus Agent' }), ['agent']);
    await addToTeam(env, agent2.userId, 'Infrastructure');
    const [a, b] = await Promise.all([
      agent.req('POST', `/api/v1/tickets/${t.id}/claim`, { version: 1 }),
      agent2.req('POST', `/api/v1/tickets/${t.id}/claim`, { version: 1 }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
  });

  it('rejects stale versions (no lost updates)', async () => {
    const t = await createIncident(emp);
    await emp.json('PATCH', `/api/v1/tickets/${t.id}`, { subject: 'Updated subject', version: 1 });
    const stale = await emp.req('PATCH', `/api/v1/tickets/${t.id}`, { subject: 'Stale write', version: 1 });
    expect(stale.statusCode).toBe(409);
  });

  it('requires reasons for hold and cancellation and enforces the transition matrix', async () => {
    const t = await createIncident(emp);
    expect((await agent.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'hold', reason: 'x' })).statusCode).toBe(409);
    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, {});
    expect((await agent.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'hold' })).statusCode).toBe(400);
    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'hold', reason: 'Waiting for vendor' });
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'accept' })).statusCode).toBe(409);
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'cancel' })).statusCode).toBe(400);
    await emp.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'cancel', reason: 'No longer needed' });
    expect((await detail(emp, t.id)).status).toBe('cancelled');
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'hello' })).statusCode).toBe(409);
  });

  it('moves awaiting-employee tickets back to in progress when the employee replies', async () => {
    const t = await createIncident(emp);
    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, {});
    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'await_employee', reason: 'Which model?' });
    await emp.json('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'Model X1' });
    expect((await detail(emp, t.id)).status).toBe('in_progress');
  });

  it('clears an incompatible assignee on transfer', async () => {
    const t = await createIncident(emp);
    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, {});
    const teams = await agent.json<{ items: Array<{ id: string; name: string }> }>('GET', '/api/v1/teams');
    const app = teams.items.find((x) => x.name === 'Application Support')!;
    expect((await agent.req('POST', `/api/v1/tickets/${t.id}/transfer`, { teamId: app.id, reason: '' })).statusCode).toBe(400);
    await agent.json('POST', `/api/v1/tickets/${t.id}/transfer`, { teamId: app.id, reason: 'Software issue' });
    const d = await detail(outsider, t.id);
    expect(d.assignee).toBeNull();
    expect(d.status).toBe('open');
    expect((await agent.req('GET', `/api/v1/tickets/${t.id}`)).statusCode).toBe(404);
  });

  it('overrides priority only with a reason and recalculates SLA', async () => {
    const t = await createIncident(emp, { urgency: 'low' });
    const before = await detail(agent, t.id);
    expect(before.priority).toBe('P4');
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/priority`, { priority: 'P1', reason: 'urgent' })).statusCode).toBe(403);
    expect((await agent.req('POST', `/api/v1/tickets/${t.id}/priority`, { priority: 'P1', reason: ' ' })).statusCode).toBe(400);
    await agent.json('POST', `/api/v1/tickets/${t.id}/priority`, { priority: 'P1', reason: 'CEO laptop' });
    const after = await detail(agent, t.id);
    expect(after.priority).toBe('P1');
    expect(new Date(after.sla.responseDueAt).getTime()).toBeLessThan(new Date(before.sla.responseDueAt).getTime());
  });

  it('creates a linked follow-up when the reopen window has passed', async () => {
    const t = await createIncident(emp);
    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, {});
    await agent.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resolve', resolutionSummary: 'Done' });
    await emp.json('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'accept' });
    await env.sql(`UPDATE tickets SET closed_at = $2::timestamptz - interval '30 days' WHERE id = $1`, [t.id, env.clock.now]);
    const r = await emp.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'reopen', reason: 'again' });
    expect(r.statusCode).toBe(409);
    expect((r.json() as { code: string }).code).toBe('reopen_window_expired');
    const f = await emp.json<{ id: string }>('POST', `/api/v1/tickets/${t.id}/follow-up`, { description: 'Same issue again' });
    expect((await detail(emp, f.id)).parentTicket.id).toBe(t.id);
  });

  it('lets agents create tickets on behalf of employees but not employees', async () => {
    expect((await emp.req('POST', '/api/v1/tickets', { type: 'incident', subject: 'For other', description: 'x', categoryId: hardware, requesterId: other.userId })).statusCode).toBe(403);
    const t = await agent.json<{ id: string }>('POST', '/api/v1/tickets', { type: 'incident', subject: 'Phoned in', description: 'Caller reports issue', categoryId: hardware, requesterId: other.userId });
    const d = await detail(other, t.id);
    expect(d.requester.id).toBe(other.userId);
    expect(d.createdBy.id).toBe(agent.userId);
  });
});

describe('authorization', () => {
  it('hides other users\' tickets, internal notes and attachments (no IDOR)', async () => {
    const t = await createIncident(emp);
    await agent.json('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'secret note', internal: true });
    expect((await other.req('GET', `/api/v1/tickets/${t.id}`)).statusCode).toBe(404);
    expect((await other.req('GET', `/api/v1/tickets/${t.id}/timeline`)).statusCode).toBe(404);
    expect((await other.req('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'x' })).statusCode).toBe(404);
    expect((await outsider.req('GET', `/api/v1/tickets/${t.id}`)).statusCode).toBe(404);
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'x', internal: true })).statusCode).toBe(403);
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/claim`, {})).statusCode).toBe(403);
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/assign`, { assigneeId: emp.userId })).statusCode).toBe(403);
    const list = await other.json<{ items: Array<{ id: string }> }>('GET', '/api/v1/tickets?q=Laptop');
    expect(list.items.find((i) => i.id === t.id)).toBeUndefined();
    const csv = await other.req('GET', '/api/v1/tickets/export.csv');
    expect(csv.body).not.toContain(t.number);
    const search = await emp.json<{ items: unknown[] }>('GET', '/api/v1/tickets?q=secret');
    expect(search.items).toHaveLength(0);
  });

  it('gives managers direct-report tickets but not sensitive ones or internal notes', async () => {
    const t = await createIncident(emp);
    const s = await createIncident(emp, { isSensitive: true, subject: 'HR matter' });
    await agent.json('POST', `/api/v1/tickets/${t.id}/comments`, { body: 'note', internal: true });
    expect((await mgr.req('GET', `/api/v1/tickets/${t.id}`)).statusCode).toBe(200);
    expect((await mgr.req('GET', `/api/v1/tickets/${s.id}`)).statusCode).toBe(404);
    const tl = await mgr.json<{ comments: unknown[] }>('GET', `/api/v1/tickets/${t.id}/timeline`);
    expect(tl.comments).toHaveLength(0);
    const reports = await mgr.json<{ items: Array<{ id: string }> }>('GET', '/api/v1/tickets?scope=reports');
    expect(reports.items.map((i) => i.id)).toContain(t.id);
    expect(reports.items.map((i) => i.id)).not.toContain(s.id);
    expect((await mgr.req('POST', `/api/v1/tickets/${t.id}/claim`, {})).statusCode).toBe(403);
  });

  it('rejects non-admin access to admin endpoints', async () => {
    for (const c of [emp, mgr, agent]) {
      expect((await c.req('GET', '/api/v1/admin/audit')).statusCode).toBe(403);
      expect((await c.req('PUT', '/api/v1/admin/settings/workflow', { value: {} })).statusCode).toBe(403);
      expect((await c.req('POST', '/api/v1/admin/branding/publish')).statusCode).toBe(403);
    }
    expect((await admin.req('GET', '/api/v1/admin/audit')).statusCode).toBe(200);
  });

  it('scopes reports and dashboards to visible tickets', async () => {
    const r = await other.json<{ rows: Array<{ n: number }> }>('GET', '/api/v1/reports/summary');
    const visible = await other.json<{ total: number }>('GET', '/api/v1/tickets');
    expect(r.rows.reduce((s, x) => s + x.n, 0)).toBe(visible.total);
    expect((await emp.req('GET', '/api/v1/reports/agents')).statusCode).toBe(403);
  });
});

describe('approvals', () => {
  it('requires manager approval, blocks premature fulfilment and prevents self-approval', async () => {
    const svc = await serviceId(env, 'VPN access');
    const t = await emp.json<{ id: string; status: string }>('POST', '/api/v1/tickets', { serviceId: svc, subject: 'Need VPN', description: 'Remote work' });
    expect(t.status).toBe('pending_approval');
    const vpnTeamAgent = await env.login(user('g4', { name: 'Vic Agent' }), ['agent']);
    await addToTeam(env, vpnTeamAgent.userId, 'Infrastructure');
    expect((await vpnTeamAgent.req('POST', `/api/v1/tickets/${t.id}/claim`, {})).statusCode).toBe(409);
    expect((await vpnTeamAgent.req('POST', `/api/v1/tickets/${t.id}/actions`, { action: 'resolve', resolutionSummary: 'x' })).statusCode).toBe(409);

    const pending = await mgr.json<{ items: Array<{ id: string; ticket: { id: string } }> }>('GET', '/api/v1/approvals');
    const ap = pending.items.find((i) => i.ticket.id === t.id)!;
    expect(ap).toBeTruthy();
    expect((await emp.req('POST', `/api/v1/approvals/${ap.id}/decision`, { decision: 'approve' })).statusCode).toBe(404);
    expect((await admin.req('POST', `/api/v1/approvals/${ap.id}/decision`, { decision: 'approve' })).statusCode).toBe(404);
    expect((await mgr.req('POST', `/api/v1/approvals/${ap.id}/decision`, { decision: 'reject' })).statusCode).toBe(400);

    const [x, y] = await Promise.all([
      mgr.req('POST', `/api/v1/approvals/${ap.id}/decision`, { decision: 'approve', comment: 'ok' }),
      mgr.req('POST', `/api/v1/approvals/${ap.id}/decision`, { decision: 'approve', comment: 'ok' }),
    ]);
    expect([x.statusCode, y.statusCode].sort()).toEqual([200, 409]);
    const d = await detail(emp, t.id);
    expect(d.status).toBe('open');
    expect(d.approvalState).toBe('approved');
    expect(d.sla).not.toBeNull();
  });

  it('routes to the administrator queue when the beneficiary has no manager, and supports reassignment', async () => {
    const svc = await serviceId(env, 'Software license');
    const t = await other.json<{ id: string; status: string }>('POST', '/api/v1/tickets', { serviceId: svc, subject: 'License', description: 'IDE license' });
    expect(t.status).toBe('pending_approval');
    const queue = await admin.json<{ items: Array<{ id: string; state: string; ticket: { id: string } }> }>('GET', '/api/v1/admin/approvals');
    const ap = queue.items.find((i) => i.ticket.id === t.id)!;
    expect(ap.state).toBe('needs_approver');
    expect((await admin.req('POST', `/api/v1/admin/approvals/${ap.id}/reassign`, { approverId: other.userId, reason: 'self' })).statusCode).toBe(400);
    await admin.json('POST', `/api/v1/admin/approvals/${ap.id}/reassign`, { approverId: mgr.userId, reason: 'Manager on record missing' });
    const mine = await mgr.json<{ items: Array<{ id: string; ticket: { id: string } }> }>('GET', '/api/v1/approvals');
    const ap2 = mine.items.find((i) => i.ticket.id === t.id)!;
    await mgr.json('POST', `/api/v1/approvals/${ap2.id}/decision`, { decision: 'reject', comment: 'Not budgeted' });
    const d = await detail(other, t.id);
    expect(d.status).toBe('rejected');
    expect(d.approvals.map((a: { state: string }) => a.state)).toEqual(['reassigned', 'rejected']);
  });

  it('invalidates approval when approval-relevant data changes', async () => {
    const svc = await serviceId(env, 'VPN access');
    const t = await emp.json<{ id: string }>('POST', '/api/v1/tickets', { serviceId: svc, subject: 'VPN 2', description: 'Need access' });
    const ap = (await mgr.json<{ items: Array<{ id: string; ticket: { id: string } }> }>('GET', '/api/v1/approvals')).items.find((i) => i.ticket.id === t.id)!;
    await mgr.json('POST', `/api/v1/approvals/${ap.id}/decision`, { decision: 'approve' });
    await env.sql('UPDATE users SET manager_id = $1 WHERE id = $2', [mgr.userId, other.userId]);
    await agent.json('PATCH', `/api/v1/tickets/${t.id}`, { beneficiaryId: other.userId });
    const d = await detail(agent, t.id);
    expect(d.status).toBe('pending_approval');
    expect(d.approvals.map((a: { state: string }) => a.state)).toEqual(['approved', 'pending']);
  });
});

describe('attachments', () => {
  const multipart = (name: string, content: Buffer, fields: Record<string, string> = {}) => {
    const boundary = '----adtest' + Math.random().toString(16).slice(2);
    const parts: Buffer[] = [];
    for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), content, Buffer.from(`\r\n--${boundary}--\r\n`));
    return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
  };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

  it('validates content, sanitizes names and authorizes downloads', async () => {
    const t = await createIncident(emp);
    const ok = multipart('../../etc/passwd/screen shot.png', png);
    const r = await emp.req('POST', `/api/v1/tickets/${t.id}/attachments`, ok.body, { 'content-type': ok.type });
    expect(r.statusCode).toBe(201);
    const id = (r.json() as { ids: string[] }).ids[0]!;
    const row = (await env.sql<{ file_name: string; storage_key: string }>('SELECT file_name, storage_key FROM ticket_attachments WHERE id = $1', [id]))[0]!;
    expect(row.file_name).toBe('screen shot.png');
    expect(row.storage_key).not.toContain('..');

    const fake = multipart('evil.png', Buffer.from('<script>alert(1)</script>'));
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/attachments`, fake.body, { 'content-type': fake.type })).statusCode).toBe(400);
    const exe = multipart('tool.exe', Buffer.from('MZ....'));
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/attachments`, exe.body, { 'content-type': exe.type })).statusCode).toBe(400);
    const html = multipart('page.html', Buffer.from('<html></html>'));
    expect((await emp.req('POST', `/api/v1/tickets/${t.id}/attachments`, html.body, { 'content-type': html.type })).statusCode).toBe(400);

    const dl = await emp.req('GET', `/api/v1/attachments/${id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment;/);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect((await other.req('GET', `/api/v1/attachments/${id}`)).statusCode).toBe(404);

    await agent.json('POST', `/api/v1/tickets/${t.id}/claim`, {});
    const internal = multipart('notes.txt', Buffer.from('internal'), { internal: 'true' });
    const ir = await agent.req('POST', `/api/v1/tickets/${t.id}/attachments`, internal.body, { 'content-type': internal.type });
    const iid = (ir.json() as { ids: string[] }).ids[0]!;
    expect((await emp.req('GET', `/api/v1/attachments/${iid}`)).statusCode).toBe(404);
    expect((await agent.req('GET', `/api/v1/attachments/${iid}`)).statusCode).toBe(200);
  });
});

describe('exports', () => {
  it('neutralizes spreadsheet formulas', async () => {
    await createIncident(emp, { subject: '=HYPERLINK("http://evil","x")' });
    const csv = await emp.req('GET', '/api/v1/tickets/export.csv');
    expect(csv.body).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(csv.body).not.toMatch(/,=HYPERLINK/);
  });
});
