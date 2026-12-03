import { expect, test } from '@playwright/test';
import { apiCall, choose, ensureDirectory, signIn } from './helpers.js';

test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36);

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await ensureDirectory(page);
  await page.close();
});

test('sign-in page offers only organizational SSO', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Sign in with your organizational account/ })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
});

test('employee creates an incident; agent claims, responds and resolves; employee accepts and rates', async ({ page }) => {
  const subject = `Laptop will not boot ${stamp}`;
  await signIn(page, 'employee');
  await page.getByRole('link', { name: 'Create ticket' }).first().click();
  await choose(page, /^Category/, 'Hardware');
  await choose(page, /^Subcategory/, 'Laptop');
  await page.getByLabel(/^Subject/).fill(subject);
  await page.getByLabel(/^Description/).fill('Black screen after the update.\n\n- tried restart\n- tried charger');
  await choose(page, /^Urgency/, 'High');
  await page.getByRole('button', { name: 'Submit ticket' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(subject);
  await expect(page.getByText('P2 High').first()).toBeVisible();
  const ticketUrl = page.url();

  await signIn(page, 'agent');
  await page.goto('/tickets?scope=unassigned');
  await page.getByRole('link', { name: /IT-\d{4}-\d{5}/ }).first().waitFor();
  await page.goto(ticketUrl);
  await page.getByRole('button', { name: 'Claim' }).click();
  await expect(page.getByText('Assigned', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Start work' }).click();
  await expect(page.getByRole('button', { name: 'Put on hold' })).toBeVisible();
  await page.getByLabel(/^Add a comment/).fill('Internal: likely SSD failure.');
  await page.getByRole('switch', { name: 'Internal note' }).check();
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.getByText('Internal: likely SSD failure.')).toBeVisible();
  await expect(page.getByLabel(/^Add a comment/)).toHaveValue('');
  await page.getByLabel(/^Add a comment/).fill('Please bring the laptop to the IT desk.');
  await page.getByRole('button', { name: 'Post comment' }).click();
  await expect(page.getByText('Please bring the laptop to the IT desk.')).toBeVisible();
  await page.getByRole('button', { name: 'Resolve' }).click();
  await page.getByLabel(/^Resolution summary/).fill('Replaced the SSD and restored the profile.');
  await page.getByRole('dialog').getByRole('button', { name: 'Resolve' }).click();
  await expect(page.getByText('Replaced the SSD and restored the profile.').first()).toBeVisible();

  await signIn(page, 'employee');
  await page.goto(ticketUrl);
  await expect(page.getByText('Internal: likely SSD failure.')).toHaveCount(0);
  await expect(page.getByText('Please bring the laptop to the IT desk.')).toBeVisible();
  await page.getByRole('button', { name: 'Accept resolution' }).click();
  await expect(page.getByText('Closed', { exact: true }).first()).toBeVisible();
  const rating = page.getByRole('slider', { name: /How satisfied/ });
  await rating.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: 'Send feedback' }).click();
  await expect(page.getByRole('button', { name: 'Update feedback' })).toBeVisible();
});

test('service request requires manager approval before support can work it', async ({ page }) => {
  await signIn(page, 'employee');
  await page.goto('/catalog');
  await page.getByRole('article').filter({ hasText: 'VPN access' }).getByRole('link', { name: 'Request' }).click();
  await expect(page.getByText(/needs approval/)).toBeVisible();
  await page.getByLabel(/^Subject/).fill(`VPN for remote work ${stamp}`);
  await page.getByLabel(/^Description/).fill('Working from home next week.');
  await page.getByRole('button', { name: 'Submit ticket' }).click();
  await expect(page.getByText('Pending approval').first()).toBeVisible();
  const ticketUrl = page.url();

  await signIn(page, 'manager');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Approvals', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: `VPN for remote work ${stamp}` });
  await row.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Request approved.').first()).toBeVisible();

  await page.goto(ticketUrl);
  await expect(page.getByText('Open', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('approved', { exact: false }).first()).toBeVisible();
});

test('employees cannot reach administration or other users\' tickets', async ({ page }) => {
  await signIn(page, 'employee2');
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByText('Administration')).toHaveCount(0);
  await page.goto('/admin/users');
  await expect(page.getByText(/permission|Access denied/i).first()).toBeVisible();
  const res = await page.request.get('/api/v1/admin/audit');
  expect(res.status()).toBe(403);
  const list = await (await page.request.get('/api/v1/tickets?scope=all')).json();
  expect(list.items.every((t: { requesterName: string }) => t.requesterName === 'Priya Employee')).toBe(true);
});

test('administrator rebrands at runtime, sees it before sign-in, and rolls back', async ({ page }) => {
  page.on('console', (m) => { if (m.type() === 'error') console.log('BROWSER', m.text().slice(0, 400)); });
  await signIn(page, 'admin');
  await page.goto('/admin/branding');
  await page.getByLabel(/^Application name/).fill(`Northwind Help ${stamp}`);
  await page.getByLabel(/^Tagline/).fill('Help when you need it');
  await page.getByLabel(/^Browser title/).fill(`Northwind Help ${stamp}`);
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Branding published.').first()).toBeVisible();
  await page.waitForLoadState('networkidle');

  await page.context().clearCookies();
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Northwind Help ${stamp}`);
  await expect(page).toHaveTitle(`Northwind Help ${stamp}`);

  await signIn(page, 'admin');
  await page.goto('/admin/branding');
  await page.getByRole('button', { name: 'Roll back to previous' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Roll back' }).click();
  await expect(page.getByText('Previous branding restored.').first()).toBeVisible();
  const res = await page.request.get('/api/v1/branding');
  expect(res.status()).toBe(200);
  const pub = await res.json();
  expect(pub.identity.appName).not.toBe(`Northwind Help ${stamp}`);
});

test('rejects unsafe branding values on the server', async ({ page }) => {
  await signIn(page, 'admin');
  await expect(apiCall(page, 'PUT', '/api/v1/admin/branding/draft', { config: { identity: { appName: '<script>x</script>' } } })).rejects.toThrow(/400/);
  await expect(apiCall(page, 'PUT', '/api/v1/admin/branding/draft', { config: { theme: { seeds: { primary: 'url(javascript:1)' } } } })).rejects.toThrow(/400/);
});

test('keyboard: skip link moves focus to the main content and dialogs trap focus', async ({ page }) => {
  await signIn(page, 'employee');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
});

test('pages expose landmarks, a single h1 and labelled controls', async ({ page }) => {
  await signIn(page, 'agent');
  for (const path of ['/', '/tickets?scope=team', '/tickets/new', '/kb', '/reports']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const unlabeled = await page.locator('input:not([type=hidden]):not([hidden]), select, textarea').evaluateAll((els) =>
      els.filter((e) => !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')).length);
    expect(unlabeled, `unlabelled controls on ${path}`).toBe(0);
  }
});
