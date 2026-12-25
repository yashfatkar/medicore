import { test as base, expect, type Page } from '@playwright/test';

const password = process.env.DEMO_PASSWORD;
if (!password) throw new Error('Set DEMO_PASSWORD');
export const API = `${process.env.E2E_API ?? 'http://localhost:4000'}/api/v1`;

/** `open('dr.asha')` gives a page where this person is logged in. Any script error on it fails the test. */
export const test = base.extend<{ open(name: string, size?: { width: number; height: number }): Promise<Page> }>({
  open: async ({ browser }, use) => {
    const errors: string[] = [], contexts: { close(): Promise<void> }[] = [];
    await use(async (name, size) => {
      const context = await browser.newContext(size ? { viewport: size } : {}), page = await context.newPage();
      contexts.push(context);
      page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
      await page.goto('/login');
      await page.getByLabel('Email').fill(`${name}@blr.example.test`);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Log in' }).click();
      await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
      return page;
    });
    for (const c of contexts) await c.close();
    expect(errors).toEqual([]);
  },
});
export { expect };

export async function api(name: string) {
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${name}@blr.example.test`, password }) });
  if (!login.ok) throw new Error(`${name} cannot log in (${login.status})`);
  const { accessToken } = ((await login.json()) as { data: { accessToken: string } }).data;
  return async (method: string, path: string, body?: object) => {
    const res = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : null) as any };
  };
}
