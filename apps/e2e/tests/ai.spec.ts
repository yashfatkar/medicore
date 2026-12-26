import { api, expect, test } from './people.js';

test('the assistant names its source, and sends an emergency to 112', async ({ open }) => {
  const p = await open('patient1');
  await p.getByRole('link', { name: 'Ask MediCore' }).click();
  await p.getByRole('button', { name: 'When can visitors come?' }).click();
  await expect(p.getByText('16:00').first()).toBeVisible();
  await expect(p.getByText(/^Visiting rules/).first()).toBeVisible();
  await p.getByLabel('Your question').fill('I have chest pain');
  await p.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(p.getByRole('alert').filter({ hasText: '112' })).toBeVisible();
});

test('the helper changes nothing until the person approves, and can undo', async ({ open }) => {
  const call = await api('patient3'), booked = async () => (await call('GET', `/appointments?status=booked&pageSize=100&from=${new Date().toISOString()}`)).json.data.length as number;
  const before = await booked(), p = await open('patient3');
  await p.getByRole('link', { name: 'Helper' }).click();
  const box = p.locator('textarea');
  await expect(box).toBeVisible();
  await box.fill('Book Dr Asha next week in the afternoon');
  await p.getByRole('button', { name: 'Send' }).click();
  await expect(p.getByRole('region', { name: 'Proposal' })).toContainText('Dr Asha Demo');
  expect(await booked()).toBe(before);
  await p.getByRole('button', { name: 'Yes, book it' }).click();
  await expect(p.getByText('Appointment booked')).toBeVisible();
  expect(await booked()).toBe(before + 1);
  await p.getByRole('button', { name: /^Undo/ }).click();
  await p.getByRole('button', { name: 'Yes, undo' }).click();
  await expect(p.getByText('The change was undone.')).toBeVisible();
  expect(await booked()).toBe(before);
});

test('everything else works while the assistant is switched off', async ({ open }) => {
  const admin = await api('admin.leela');
  expect((await admin('PATCH', '/ai/settings', { enabled: false })).status).toBe(200);
  try {
    const p = await open('patient1');
    await p.getByRole('link', { name: 'Ask MediCore' }).click();
    await p.getByRole('button', { name: 'When can visitors come?' }).click();
    await expect(p.getByText('switched off')).toBeVisible();
    await p.getByRole('link', { name: 'Appointments' }).click();
    await p.getByRole('button', { name: 'Book an appointment' }).click();
    await expect(p.getByRole('dialog').getByLabel('Doctor')).toBeVisible();
  } finally { await admin('PATCH', '/ai/settings', { enabled: true }); }
});
