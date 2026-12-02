/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed API payloads in tests */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addToTeam, categoryId, createTestEnv, user, type Client, type TestEnv } from '../support/harness.js';

let env: TestEnv;
let admin: Client;
let agent: Client;
let emp: Client;
let other: Client;

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
function multipart(name: string, content: Buffer) {
  const boundary = '----adtest' + Math.random().toString(16).slice(2);
  const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), content, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { body, type: `multipart/form-data; boundary=${boundary}` };
}

beforeAll(async () => {
  const a = user('ad');
  env = await createTestEnv({ bootstrapAdmin: a });
  admin = await env.login(a);
  agent = await env.login(user('g1'), ['agent']);
  emp = await env.login(user('e1'));
  other = await env.login(user('e2'));
  await addToTeam(env, agent.userId, 'Infrastructure');
});
afterAll(async () => env.close());

describe('knowledge base', () => {
  it('hides drafts from employees, records revisions and searches published articles', async () => {
    expect((await emp.req('POST', '/api/v1/kb/articles', { title: 'Nope', body: 'x', status: 'published' })).statusCode).toBe(403);
    const d = await agent.json<{ id: string }>('POST', '/api/v1/kb/articles', { title: 'Connect to VPN', body: 'Open the **VPN** client.', status: 'draft' });
    expect((await emp.req('GET', `/api/v1/kb/articles/${d.id}`)).statusCode).toBe(404);
    expect((await emp.json<any>('GET', '/api/v1/kb/articles?q=VPN')).items).toHaveLength(0);
    await agent.json('PUT', `/api/v1/kb/articles/${d.id}`, { title: 'Connect to VPN', body: 'Open the **VPN** client and sign in.', status: 'published', version: 1 });
    expect((await agent.req('PUT', `/api/v1/kb/articles/${d.id}`, { title: 'Stale', body: 'x', status: 'published', version: 1 })).statusCode).toBe(409);
    const found = await emp.json<any>('GET', '/api/v1/kb/articles?q=vpn');
    expect(found.items.map((i: any) => i.id)).toContain(d.id);
    const article = await emp.json<any>('GET', `/api/v1/kb/articles/${d.id}`);
    expect(article.canEdit).toBe(false);
    const revs = await agent.json<any>('GET', `/api/v1/kb/articles/${d.id}/revisions`);
    expect(revs.items.map((r: any) => r.version)).toEqual([2, 1]);
    expect((await emp.req('GET', `/api/v1/kb/articles/${d.id}/revisions`)).statusCode).toBe(403);
  });
});

describe('assets', () => {
  it('restricts serial numbers and associates assets with tickets', async () => {
    expect((await emp.req('POST', '/api/v1/assets', { tag: 'X', assetType: 'Laptop' })).statusCode).toBe(403);
    const a = await agent.json<{ id: string }>('POST', '/api/v1/assets', { tag: 'LT-0001', assetType: 'Laptop', manufacturer: 'Acme', model: 'Book 14', serialNumber: 'SN-SECRET', assignedUserId: emp.userId });
    expect((await agent.req('POST', '/api/v1/assets', { tag: 'LT-0001', assetType: 'Laptop' })).statusCode).toBe(400);
    const mine = await emp.json<any>('GET', '/api/v1/assets/mine');
    expect(mine.items[0].tag).toBe('LT-0001');
    expect(mine.items[0].serialNumber).toBeUndefined();
    expect((await other.req('GET', `/api/v1/assets/${a.id}`)).statusCode).toBe(404);
    expect((await other.req('POST', '/api/v1/tickets', { type: 'incident', subject: 'Not mine', description: 'x', categoryId: await categoryId(env, 'Hardware'), assetId: a.id })).statusCode).toBe(400);
    const t = await emp.json<{ id: string }>('POST', '/api/v1/tickets', { type: 'incident', subject: 'Laptop fan noise', description: 'Loud fan', categoryId: await categoryId(env, 'Hardware'), assetId: a.id });
    const detail = await agent.json<any>('GET', `/api/v1/assets/${a.id}`);
    expect(detail.serialNumber).toBe('SN-SECRET');
    expect(detail.tickets.map((x: any) => x.id)).toContain(t.id);
    const list = await agent.json<any>('GET', '/api/v1/assets?q=book');
    expect(list.total).toBe(1);
    await agent.json('PUT', `/api/v1/assets/${a.id}`, { tag: 'LT-0001', assetType: 'Laptop', status: 'in_repair', assignedUserId: emp.userId });
  });
});

describe('catalog and reports', () => {
  it('serves catalog data and every report with scope', async () => {
    const cats = await emp.json<any>('GET', '/api/v1/catalog/categories');
    expect(cats.items.length).toBe(12);
    const svcs = await emp.json<any>('GET', '/api/v1/catalog/services');
    expect(svcs.items.some((s: any) => s.name === 'VPN access' && s.requiresApproval)).toBe(true);
    const users = await emp.json<any>('GET', '/api/v1/users/search?q=User');
    expect(users.items.length).toBeGreaterThan(0);
    expect((await emp.req('GET', '/api/v1/teams/00000000-0000-0000-0000-000000000000/members')).statusCode).toBe(403);
    for (const name of ['summary', 'aging', 'sla', 'categories', 'departments', 'approvals', 'resolution-time', 'satisfaction', 'reopened', 'agents', 'assets']) {
      const r = await agent.req('GET', `/api/v1/reports/${name}?from=2025-06-01&to=2027-01-01`);
      expect(r.statusCode, name).toBe(200);
      const csv = await agent.req('GET', `/api/v1/reports/${name}?format=csv`);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
    }
    expect((await agent.req('GET', '/api/v1/reports/summary?from=2026-05-01&to=2026-01-01')).statusCode).toBe(400);
    const dash = await admin.json<any>('GET', '/api/v1/dashboard');
    expect(dash.admin).toBeTruthy();
    expect((await emp.json<any>('GET', '/api/v1/dashboard')).agent).toBeUndefined();
  });
});

describe('administration', () => {
  it('manages configuration with validation and audit', async () => {
    await admin.json('PUT', '/api/v1/admin/settings/workflow', { value: { autoCloseDays: 3, reopenWindowDays: 7, approvalDueHours: 24, approvalReminderHours: 24, slaWarningPercent: 75, feedbackEditDays: 7 } });
    expect((await admin.req('PUT', '/api/v1/admin/settings/workflow', { value: { autoCloseDays: 0 } })).statusCode).toBe(400);
    expect((await admin.req('PUT', '/api/v1/admin/settings/display', { value: { defaultTimezone: 'Mars/Base' } })).statusCode).toBe(400);
    expect((await admin.req('PUT', '/api/v1/admin/settings/priority_matrix', { value: { individual: { low: 'P9' } } })).statusCode).toBe(400);
    const settings = await admin.json<any>('GET', '/api/v1/admin/settings');
    expect(settings.settings.workflow.autoCloseDays).toBe(3);

    const dep = await admin.json<{ id: string }>('POST', '/api/v1/admin/departments', { name: 'Finance' });
    expect((await admin.req('POST', '/api/v1/admin/departments', { name: 'Finance' })).statusCode).toBe(409);
    await admin.json('PATCH', `/api/v1/admin/users/${emp.userId}`, { departmentId: dep.id, managerId: other.userId });
    expect((await admin.req('PATCH', `/api/v1/admin/users/${other.userId}`, { managerId: emp.userId })).statusCode).toBe(400); // reporting loop

    const team = await admin.json<{ id: string }>('POST', '/api/v1/admin/teams', { name: 'Field Support' });
    await admin.json('PUT', `/api/v1/admin/teams/${team.id}/members`, { members: [{ userId: agent.userId, isLead: true }] });
    const cat = await admin.json<{ id: string }>('POST', '/api/v1/admin/categories', { name: 'Printers', defaultTeamId: team.id });
    await admin.json('POST', '/api/v1/admin/categories', { name: 'Toner', parentId: cat.id });
    const svc = await admin.json<{ id: string }>('POST', '/api/v1/admin/services', { name: 'Printer setup', type: 'service_request', categoryId: cat.id, teamId: team.id });
    await admin.json('PATCH', `/api/v1/admin/services/${svc.id}`, { isActive: false });
    const sla = await admin.json<any>('GET', '/api/v1/admin/sla');
    await admin.json('PATCH', `/api/v1/admin/sla/policies/${sla.policies[0].id}`, { responseMinutes: 45 });
    await admin.json('PATCH', `/api/v1/admin/calendars/${sla.calendars[0].id}`, { workDays: [1, 2, 3, 4, 5, 6] });
    const hol = await admin.json<{ id: string }>('POST', `/api/v1/admin/calendars/${sla.calendars[0].id}/holidays`, { date: '2026-08-15', name: 'Independence Day' });
    await admin.json('DELETE', `/api/v1/admin/holidays/${hol.id}`);
    await admin.json('PUT', '/api/v1/admin/templates/ticket_created', { subject: '[{{ticketNumber}}] Received', body: 'We got it.' });
    const tickets = await admin.json<any>('POST', `/api/v1/admin/teams/${team.id}/reassign-open`, { targetTeamId: sla.calendars.length ? (await admin.json<any>('GET', '/api/v1/teams')).items[0].id : team.id });
    expect(tickets.moved).toBeGreaterThanOrEqual(0);

    const audit = await admin.json<any>('GET', '/api/v1/admin/audit?action=config.');
    expect(audit.total).toBeGreaterThan(5);
    const health = await admin.json<any>('GET', '/api/v1/admin/health');
    expect(health.database.ok).toBe(true);
    expect((await env.anon().req('GET', '/health/live')).statusCode).toBe(200);
    expect((await env.anon().req('GET', '/health/ready')).statusCode).toBe(200);
    const users = await admin.json<any>('GET', '/api/v1/admin/users?q=User&role=agent');
    expect(users.items.every((u: any) => u.roles.includes('agent'))).toBe(true);
  });
});

describe('branding administration', () => {
  it('validates assets, publishes, rolls back, resets, exports and imports', async () => {
    const svg = multipart('logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
    expect((await admin.req('POST', '/api/v1/admin/branding/assets', svg.body, { 'content-type': svg.type })).statusCode).toBe(400);
    const spoof = multipart('logo.png', Buffer.from('<html>not an image</html>'));
    expect((await admin.req('POST', '/api/v1/admin/branding/assets', spoof.body, { 'content-type': spoof.type })).statusCode).toBe(400);
    const ok = multipart('logo.png', png);
    expect((await agent.req('POST', '/api/v1/admin/branding/assets', ok.body, { 'content-type': ok.type })).statusCode).toBe(403);
    const up = await admin.req('POST', '/api/v1/admin/branding/assets', ok.body, { 'content-type': ok.type });
    expect(up.statusCode).toBe(201);
    const assetId = (up.json() as { id: string }).id;
    const asset = await env.anon().req('GET', `/api/v1/branding/assets/${assetId}`);
    expect(asset.headers['content-type']).toBe('image/png');
    expect(asset.headers['x-content-type-options']).toBe('nosniff');

    expect((await admin.req('POST', '/api/v1/admin/branding/publish')).statusCode).toBe(409); // no draft
    await admin.json('PUT', '/api/v1/admin/branding/draft', { config: { identity: { appName: 'Contoso Service Desk' }, assets: { logo: assetId }, theme: { seeds: { primary: '#0F766E' } } } });
    expect((await env.anon().json<any>('GET', '/api/v1/branding')).identity.appName).toBe('Absolute Desk'); // draft is not public
    await admin.json('POST', '/api/v1/admin/branding/publish');
    const pub = await env.anon().json<any>('GET', '/api/v1/branding');
    expect(pub.identity.appName).toBe('Contoso Service Desk');
    expect(pub.assets.logo).toBe(`/api/v1/branding/assets/${assetId}`);
    expect(JSON.stringify(pub)).not.toMatch(/secret|password|smtp/i);

    const exp = await admin.json<any>('GET', '/api/v1/admin/branding/export');
    expect(exp.assets.logo.dataBase64).toBeTruthy();
    await admin.json('POST', '/api/v1/admin/branding/rollback');
    expect((await env.anon().json<any>('GET', '/api/v1/branding')).identity.appName).toBe('Absolute Desk');
    await admin.json('POST', '/api/v1/admin/branding/import', { package: exp });
    await admin.json('POST', '/api/v1/admin/branding/publish');
    expect((await env.anon().json<any>('GET', '/api/v1/branding')).identity.appName).toBe('Contoso Service Desk');
    expect((await admin.req('POST', '/api/v1/admin/branding/import', { package: { format: 'other' } })).statusCode).toBe(400);
    const bad = { ...exp, assets: { logo: { contentType: 'image/png', fileName: 'x.png', dataBase64: Buffer.from('MZ-executable').toString('base64') } } };
    expect((await admin.req('POST', '/api/v1/admin/branding/import', { package: bad })).statusCode).toBe(400);
    await admin.json('POST', '/api/v1/admin/branding/reset');
    expect((await env.anon().json<any>('GET', '/api/v1/branding')).identity.appName).toBe('Absolute Desk');
    const view = await admin.json<any>('GET', '/api/v1/admin/branding');
    expect(view.history.length).toBeGreaterThanOrEqual(4);
    const actions = (await env.sql<{ action: string }>(`SELECT DISTINCT action FROM audit_logs WHERE entity_type = 'branding'`)).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['branding.publish', 'branding.rollback', 'branding.reset', 'branding.import', 'branding.export']));
  });

  it('keeps published branding across restarts (startup never overwrites it)', async () => {
    const { ensureBranding } = await import('../../src/server/modules/branding.js');
    await admin.json('PUT', '/api/v1/admin/branding/draft', { config: { identity: { appName: 'Persisted Brand' } } });
    await admin.json('POST', '/api/v1/admin/branding/publish');
    await ensureBranding(env.pool, null, () => {});
    expect((await env.anon().json<any>('GET', '/api/v1/branding')).identity.appName).toBe('Persisted Brand');
  });
});
