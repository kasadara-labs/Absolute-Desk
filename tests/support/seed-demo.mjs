// Seeds realistic demo data into a LOCAL evaluation stack (compose.local.yaml) through the public API,
// signing in through the test-only identity provider. Never run against production.
// Usage: node tests/support/seed-demo.mjs   (BASE_URL defaults to http://localhost:3000)
const base = process.env.BASE_URL ?? 'http://localhost:3000';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) {
  console.error('seed-demo only runs against a local stack (localhost).');
  process.exit(1);
}
const OID = {
  admin: '00000000-0000-4000-8000-00000000ad01',
  agent: '00000000-0000-4000-8000-00000000a601',
  agent2: '00000000-0000-4000-8000-00000000a602',
  manager: '00000000-0000-4000-8000-00000000ae01',
  ravi: '00000000-0000-4000-8000-00000000e001',
  priya: '00000000-0000-4000-8000-00000000e002',
};

async function login(who) {
  let r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authz = new URL(r.headers.get('location'));
  authz.searchParams.set('mock_user', OID[who]);
  r = await fetch(authz, { redirect: 'manual' });
  const cb = new URL(r.headers.get('location'));
  r = await fetch(new URL(cb.pathname + cb.search, base), { redirect: 'manual' });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const me = await (await fetch(`${base}/api/v1/me`, { headers: { cookie } })).json();
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { cookie, 'x-csrf-token': me.csrfToken, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (!res.ok) throw new Error(`${who} ${method} ${path} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  };
  return { id: me.user.id, call };
}

const u = {};
for (const k of Object.keys(OID)) u[k] = await login(k);
const A = u.admin.call;

// Directory, roles, teams.
const users = (await A('GET', '/api/v1/admin/users?pageSize=100')).items;
const id = (name) => users.find((x) => x.displayName === name).id;
const ensureDept = async (name) => {
  const all = (await A('GET', '/api/v1/admin/departments')).items;
  return all.find((d) => d.name === name)?.id ?? (await A('POST', '/api/v1/admin/departments', { name })).id;
};
const ensureLoc = async (name) => {
  const all = (await A('GET', '/api/v1/admin/locations')).items;
  return all.find((d) => d.name === name)?.id ?? (await A('POST', '/api/v1/admin/locations', { name })).id;
};
const eng = await ensureDept('Engineering');
const fin = await ensureDept('Finance');
const itd = await ensureDept('Information Technology');
const cbe = await ensureLoc('Coimbatore');
await ensureLoc('Chennai');
await A('PUT', `/api/v1/admin/users/${id('Arjun Agent')}/roles`, { roles: ['agent'] });
await A('PUT', `/api/v1/admin/users/${id('Neha Network')}/roles`, { roles: ['agent'] });
await A('PUT', `/api/v1/admin/users/${id('Meera Manager')}/roles`, { roles: ['manager'] });
await A('PATCH', `/api/v1/admin/users/${id('Ravi Employee')}`, { managerId: id('Meera Manager'), departmentId: eng, locationId: cbe, employeeId: 'K1042', designation: 'Software Engineer' });
await A('PATCH', `/api/v1/admin/users/${id('Priya Employee')}`, { managerId: id('Meera Manager'), departmentId: fin, locationId: cbe, employeeId: 'K1077', designation: 'Financial Analyst' });
await A('PATCH', `/api/v1/admin/users/${id('Meera Manager')}`, { departmentId: eng, employeeId: 'K0311', designation: 'Engineering Manager' });
await A('PATCH', `/api/v1/admin/users/${id('Arjun Agent')}`, { departmentId: itd, employeeId: 'K0901', designation: 'IT Support Engineer' });
const teams = (await A('GET', '/api/v1/admin/teams')).items;
const team = (n) => teams.find((t) => t.name === n);
for (const [tn, members] of [['Infrastructure', [['Arjun Agent', true], ['Neha Network', false]]], ['General IT', [['Arjun Agent', false], ['Neha Network', true]]], ['Application Support', [['Neha Network', false]]], ['Cloud and DevOps', [['Arjun Agent', false]]]]) {
  await A('PUT', `/api/v1/admin/teams/${team(tn).id}/members`, { members: members.map(([n, lead]) => ({ userId: id(n), isLead: lead })) });
}

// Reference data.
const cats = (await A('GET', '/api/v1/catalog/categories')).items;
const cat = (n, s) => { const c = cats.find((x) => x.name === n); return { categoryId: c.id, subcategoryId: s ? c.subcategories.find((x) => x.name === s).id : null }; };
const svcs = (await A('GET', '/api/v1/catalog/services')).items;
const svc = (n) => svcs.find((x) => x.name === n).id;

const asset = await u.agent.call('POST', '/api/v1/assets', { tag: `LT-${Date.now().toString().slice(-5)}`, assetType: 'Laptop', manufacturer: 'Lenovo', model: 'ThinkPad T14 Gen 5', serialNumber: 'PF4X9K21', assignedUserId: id('Ravi Employee'), locationId: cbe, status: 'in_use' }).catch(() => null);
await u.agent.call('POST', '/api/v1/assets', { tag: `MN-${Date.now().toString().slice(-5)}`, assetType: 'Monitor', manufacturer: 'Dell', model: 'P2723DE', serialNumber: 'CN0D27Q', assignedUserId: id('Priya Employee'), status: 'in_use' }).catch(() => null);

const create = (who, body) => u[who].call('POST', '/api/v1/tickets', body);
const act = (who, t, action, extra = {}) => u[who].call('POST', `/api/v1/tickets/${t.id}/actions`, { action, ...extra });
const comment = (who, t, body, internal = false) => u[who].call('POST', `/api/v1/tickets/${t.id}/comments`, { body, internal });

const t1 = await create('ravi', { type: 'incident', subject: 'Laptop does not start after Windows update', description: 'After last night\'s update the laptop shows a black screen.\n\n- Tried a restart\n- Tried another charger\n\nI have a client demo at 3 PM.', ...cat('Hardware', 'Laptop'), impact: 'individual', urgency: 'high', assetId: asset?.id ?? null, tags: ['update', 'boot'] });
await u.agent.call('POST', `/api/v1/tickets/${t1.id}/claim`, {});
await act('agent', t1, 'start');
await comment('agent', t1, 'Likely a failed driver update. Checking the recovery partition.', true);
await comment('agent', t1, 'Hi Ravi, please bring the laptop to the IT desk on the 2nd floor. A loaner is ready for your demo.');
await comment('ravi', t1, 'Thanks, on my way.');

const t2 = await create('priya', { type: 'incident', subject: 'Outlook keeps asking for password', description: 'Outlook prompts for my password every few minutes since this morning.', ...cat('Email and Collaboration', 'Outlook'), impact: 'individual', urgency: 'medium' });
await u.agent2.call('POST', `/api/v1/tickets/${t2.id}/claim`, {});
await act('agent2', t2, 'await_employee', { reason: 'Please share a screenshot of the prompt and confirm whether you changed your password recently.' });

const t3 = await create('ravi', { serviceId: svc('VPN access'), subject: 'VPN access for client project', description: 'I need VPN access to work from the client site next week.' });
const t4 = await create('priya', { serviceId: svc('Software license'), subject: 'Power BI Pro license', description: 'Need a Power BI Pro license for monthly finance dashboards.' });
const appr = (await u.manager.call('GET', '/api/v1/approvals')).items;
const a4 = appr.find((a) => a.ticket.id === t4.id);
await u.manager.call('POST', `/api/v1/approvals/${a4.id}/decision`, { decision: 'approve', comment: 'Approved for the finance reporting project.' });
void t3;

const t5 = await create('ravi', { type: 'incident', subject: 'Wi-Fi drops in meeting room 4B', description: 'The connection drops every few minutes in room 4B. Several colleagues see the same.', ...cat('Network', 'Wi-Fi'), impact: 'team', urgency: 'high' });
await u.agent2.call('POST', `/api/v1/tickets/${t5.id}/claim`, {});
await act('agent2', t5, 'start');
await act('agent2', t5, 'resolve', { resolutionSummary: 'Replaced the faulty access point in 4B and updated its firmware.' });
await act('ravi', t5, 'accept');
await u.ravi.call('PUT', `/api/v1/tickets/${t5.id}/feedback`, { rating: 5, comment: 'Quick fix, thank you!' });

const t6 = await create('priya', { type: 'incident', subject: 'Suspicious email asking to verify bank details', description: 'Received an email claiming to be from our bank asking me to verify account details via a link.', ...cat('Information Security', 'Phishing'), impact: 'organization', urgency: 'high', isSensitive: true });
void t6;
const t7 = await create('ravi', { type: 'service_request', subject: 'Install Docker Desktop', description: 'Please install Docker Desktop for local development.', ...cat('Software', 'Installation'), impact: 'individual', urgency: 'low' });
await u.agent2.call('POST', `/api/v1/tickets/${t7.id}/claim`, {});
await act('agent2', t7, 'hold', { reason: 'Waiting for license confirmation from procurement.' });
await create('ravi', { serviceId: svc('General assistance'), subject: 'Printer on 3rd floor prints blank pages', description: 'The shared printer near the pantry prints blank pages.' });
const t9 = await create('priya', { type: 'incident', subject: 'Excel crashes when opening large files', description: 'Excel closes without an error when opening files above 50 MB.', ...cat('Software', 'Application issue'), impact: 'individual', urgency: 'medium' });
await u.agent2.call('POST', `/api/v1/tickets/${t9.id}/claim`, {});
await act('agent2', t9, 'resolve', { resolutionSummary: 'Installed the 64-bit Office build and repaired the installation.' });

// Knowledge base.
const kb = [
  ['Connect to the corporate VPN', 'Network', '## Before you start\n\nYou need an approved **VPN access** request.\n\n1. Open the VPN client from the Start menu.\n2. Enter `vpn.example.com` as the server.\n3. Sign in with your organizational account and approve the MFA prompt.\n\nIf the connection fails, restart the client and try again.', 'published'],
  ['Set up multi-factor authentication', 'Access Management', 'Use the Microsoft Authenticator app.\n\n- Install the app on your phone\n- Visit https://aka.ms/mfasetup\n- Scan the QR code', 'published'],
  ['Fix Outlook password prompts', 'Email and Collaboration', 'Clear cached credentials in **Credential Manager**, then restart Outlook.', 'published'],
  ['Request a new laptop (draft)', 'IT Assets', 'Draft guidance for laptop requests.', 'draft'],
];
for (const [title, c, body, status] of kb) await u.agent.call('POST', '/api/v1/kb/articles', { title, body, status, categoryId: cats.find((x) => x.name === c).id });

console.log('demo data seeded');
