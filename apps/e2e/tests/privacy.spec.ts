import { AxeBuilder } from '@axe-core/playwright';
import { API, api, expect, test } from './people.js';

test('pages of other roles and records of other people stay closed', async ({ open, page }) => {
  await page.goto('/records');
  await page.waitForURL('**/login');
  const patient = await open('patient2');
  for (const path of ['/patients', '/status', '/audit', '/documents', '/ai']) {
    await patient.goto(path);
    await expect(patient.getByText('not for your role')).toBeVisible();
  }
  const first = await api('patient1'), second = await api('patient2');
  const { patientId } = (await first('GET', '/auth/me')).json.data;
  for (const part of ['', '/encounters', '/prescriptions', '/lab-orders', '/invoices', '/consents', '/exchanges']) expect((await second('GET', `/patients/${patientId}${part}`)).status, part).toBe(404);
});

test('after logging out, the back button shows nothing', async ({ open }) => {
  const p = await open('patient1');
  await p.getByRole('link', { name: 'Records' }).click();
  await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
  await p.getByRole('button', { name: 'Log out' }).click();
  await p.waitForURL('**/login');
  await p.goBack();
  await p.waitForURL('**/login');
});

const PAGES: [string, string[]][] = [
  ['patient1', ['/', '/records', '/bills', '/consent', '/helper', '/assistant']], ['reception.rohan', ['/', '/patients', '/waitlist']], ['dr.asha', ['/', '/patients']], ['nurse.meera', ['/']],
  ['lab.sara', ['/', '/file-check']], ['billing.imran', ['/']], ['admin.leela', ['/', '/doctors', '/reports', '/messages', '/documents', '/ai', '/status', '/audit']],
];
for (const [name, paths] of PAGES) {
  test(`${name}: every page can be used by everybody, also on a phone`, async ({ open }) => {
    const p = await open(name, { width: 390, height: 800 });
    for (const path of paths) {
      await p.goto(path);
      await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(p.getByText('Loading…')).toHaveCount(0);
      const found = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      expect(found.violations.map((v) => `${path}: ${v.id} at ${v.nodes[0]?.target}`)).toEqual([]);
      expect(await p.evaluate(() => document.documentElement.scrollWidth), `${path} is wider than the screen`).toBeLessThanOrEqual(390);
    }
  });
}

test('the browser is told to protect the pages', async ({ request }) => {
  const web = (await request.get('/login')).headers(), res = await fetch(`${API}/auth/me`);
  expect(web['x-powered-by']).toBeUndefined();
  expect(res.headers.get('x-powered-by')).toBeNull();
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
});
