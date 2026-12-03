// Load test against a running development stack with the test identity provider (see docs/testing.md).
// Usage: node tests/support/load-test.mjs   (BASE_URL defaults to http://localhost:3000)
const base = process.env.BASE_URL ?? 'http://localhost:3000';
async function login(name) {
  let r = await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const authz = new URL(r.headers.get('location'));
  const users = { agent: '00000000-0000-4000-8000-00000000a601', emp: '00000000-0000-4000-8000-00000000e001' };
  authz.searchParams.set('mock_user', users[name]);
  r = await fetch(authz, { redirect: 'manual' });
  r = await fetch(r.headers.get('location').replace('http://localhost:3000', base), { redirect: 'manual' });
  return r.headers.get('set-cookie').split(';')[0];
}
const cookies = { agent: await login('agent'), emp: await login('emp') };
const routes = [
  ['agent', '/api/v1/tickets?scope=team&pageSize=25'],
  ['agent', '/api/v1/tickets?scope=all&q=synthetic&pageSize=25'],
  ['agent', '/api/v1/tickets?scope=team&status=open&sort=priority&dir=asc&page=20'],
  ['agent', '/api/v1/dashboard'],
  ['emp', '/api/v1/tickets?scope=mine'],
  ['emp', '/api/v1/notifications/unread-count'],
];
const lat = {}; let errors = 0;
const end = Date.now() + 20000;
await Promise.all(Array.from({ length: 25 }, async (_, w) => {
  let i = w;
  while (Date.now() < end) {
    const [who, url] = routes[i++ % routes.length];
    const t = performance.now();
    const r = await fetch(base + url, { headers: { cookie: cookies[who] } });
    await r.arrayBuffer();
    if (!r.ok) errors++;
    (lat[url] ??= []).push(performance.now() - t);
  }
}));
const all = Object.values(lat).flat().sort((a, b) => a - b);
const p = (arr, q) => arr[Math.floor(arr.length * q)]?.toFixed(1);
for (const [u, a] of Object.entries(lat)) { a.sort((x, y) => x - y); console.log(p(a, 0.5), p(a, 0.95), a.length, u); }
console.log('TOTAL requests', all.length, 'errors', errors, 'p50', p(all, 0.5), 'p95', p(all, 0.95), 'p99', p(all, 0.99), 'rps', (all.length / 20).toFixed(0));
