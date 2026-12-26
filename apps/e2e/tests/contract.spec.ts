import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { API, api, expect, test } from './people.js';

test('the running API answers as its published document says', async ({ page }) => {
  const doc = await (await fetch(`${API}/openapi.json`)).json() as any;
  const ajv = addFormats.default(new Ajv2020.default({ strict: false, allErrors: true }));
  ajv.addSchema({ $id: 'doc', components: doc.components });
  const matches = (path: string, body: unknown) => {
    const schema = JSON.parse(JSON.stringify(doc.paths[path].get.responses['200'].content['application/json'].schema).replaceAll('"#/', '"doc#/'));
    expect(ajv.validate(schema, body), `${path}: ${ajv.errorsText()}`).toBe(true);
  };
  const today = new Date().toISOString().slice(0, 10), start = new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10);
  const admin = await api('admin.leela'), patient = await api('patient1'), { patientId } = (await patient('GET', '/auth/me')).json.data;
  for (const kind of ['utilization', 'wait-times', 'lab-turnaround', 'population']) {
    const r = await admin('GET', `/reports/${kind}?from=${start}&to=${today}`);
    expect(r.status, `${kind} ${JSON.stringify(r.json)}`).toBe(200);
    matches(`/reports/${kind}`, r.json);
  }
  for (const path of ['/staff', '/documents', '/ai/status', '/messages', '/audit-logs', '/departments', '/ops/status']) matches(path, (await admin('GET', path)).json);
  for (const part of ['encounters', 'prescriptions', 'lab-orders', 'invoices', 'consents', 'exchanges']) matches(`/patients/{id}/${part}`, (await patient('GET', `/patients/${patientId}/${part}`)).json);

  await page.goto(`${API}/docs`);
  await expect(page.getByRole('heading', { name: /MediCore API/ })).toBeVisible();
  await expect(page.getByText('Book an appointment')).toHaveCount(0); // groups are closed at first
  await page.locator('#operations-tag-Appointments').click();
  await expect(page.getByText('Book an appointment')).toBeVisible();
});
