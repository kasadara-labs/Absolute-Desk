import { expect, type Page } from '@playwright/test';

export const USERS = {
  admin: 'Asha Admin',
  agent: 'Arjun Agent',
  manager: 'Meera Manager',
  employee: 'Ravi Employee',
  employee2: 'Priya Employee',
} as const;

export const OIDS = {
  admin: '00000000-0000-4000-8000-00000000ad01',
  agent: '00000000-0000-4000-8000-00000000a601',
  manager: '00000000-0000-4000-8000-00000000ae01',
  employee: '00000000-0000-4000-8000-00000000e001',
};

/** Signs in through the real OIDC redirect flow using the test-only identity provider's account picker. */
export async function signIn(page: Page, who: keyof typeof USERS): Promise<void> {
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByRole('link', { name: /Sign in with your organizational account/ }).click();
  await page.getByRole('link', { name: new RegExp(USERS[who]) }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
}

export async function apiCall<T = unknown>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  const me = await (await page.request.get('/api/v1/me')).json();
  const res = await page.request.fetch(url, { method, data: body, headers: { 'x-csrf-token': me.csrfToken } });
  if (!res.ok()) throw new Error(`${method} ${url} -> ${res.status()} ${await res.text()}`);
  return (await res.text() ? res.json() : {}) as T;
}

/** Idempotent role and team setup performed by the administrator through the API. */
export async function ensureDirectory(page: Page): Promise<void> {
  for (const who of ['agent', 'manager', 'employee', 'employee2'] as const) {
    await signIn(page, who);
  }
  await signIn(page, 'admin');
  const users = await apiCall<{ items: Array<{ id: string; displayName: string }> }>(page, 'GET', '/api/v1/admin/users?pageSize=100');
  const id = (name: string) => users.items.find((u) => u.displayName === name)!.id;
  await apiCall(page, 'PUT', `/api/v1/admin/users/${id(USERS.agent)}/roles`, { roles: ['agent'] });
  await apiCall(page, 'PUT', `/api/v1/admin/users/${id(USERS.manager)}/roles`, { roles: ['manager'] });
  await apiCall(page, 'PATCH', `/api/v1/admin/users/${id(USERS.employee)}`, { managerId: id(USERS.manager) });
  const teams = await apiCall<{ items: Array<{ id: string; name: string; members: Array<{ userId: string; isLead: boolean }> }> }>(page, 'GET', '/api/v1/admin/teams');
  for (const name of ['Infrastructure', 'General IT']) {
    const t = teams.items.find((x) => x.name === name)!;
    if (!t.members.some((m) => m.userId === id(USERS.agent))) {
      await apiCall(page, 'PUT', `/api/v1/admin/teams/${t.id}/members`, { members: [...t.members, { userId: id(USERS.agent), isLead: true }] });
    }
  }
}

export async function choose(page: Page, label: string | RegExp, option: string | RegExp): Promise<void> {
  await page.getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option }).first().click();
}
