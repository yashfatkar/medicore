import { expect, test } from './people.js';

test('a patient goes from the front desk to the paid bill', async ({ open }) => {
  test.setTimeout(180_000);
  const name = `Journey ${Date.now().toString().slice(-6)}`;

  const desk = await open('reception.rohan');
  await desk.getByRole('link', { name: 'Patients' }).click();
  await desk.getByRole('button', { name: 'Register patient' }).click();
  const form = desk.getByRole('dialog');
  await form.getByRole('button', { name: 'Register patient' }).click();
  await expect(form.getByText('Choose one')).toBeVisible(); // empty form is refused
  await form.getByLabel('Full name').fill(name);
  await form.getByLabel('Date of birth').fill('1990-05-04');
  await form.getByLabel('Sex').selectOption('female');
  await form.getByRole('checkbox').check();
  await form.getByRole('button', { name: 'Register patient' }).click();
  await expect(desk.getByRole('heading', { name })).toBeVisible();
  const patientUrl = desk.url(), mrn = /BLR-P\d+/.exec(await desk.getByRole('main').innerText())![0];

  await desk.getByRole('button', { name: 'Book appointment' }).click();
  const booking = desk.getByRole('dialog');
  await booking.getByLabel('Doctor').selectOption({ label: 'Dr Asha Demo, Cardiology' });
  await booking.getByRole('button', { name: 'Later' }).click();
  await booking.locator('button.figures').last().click();
  await booking.getByRole('button', { name: /^Book / }).click();
  await expect(booking).toBeHidden();
  await desk.getByRole('button', { name: 'Check in' }).click();
  await expect(desk.getByText('Checked in').first()).toBeVisible();
  const day = /\d+ \w+ \d{4}/.exec(await desk.getByRole('main').getByRole('listitem').first().innerText())![0];
  const date = new Date(`${day.replace('Sept', 'Sep')} UTC`).toISOString().slice(0, 10);

  const doctor = await open('dr.asha');
  await doctor.getByLabel('Go to date').fill(date);
  await doctor.getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: 'Start visit' }).click();
  await doctor.waitForURL('**/visits/*');
  await doctor.getByLabel('Notes for this visit').fill('Synthetic note');
  await doctor.getByRole('button', { name: 'Add prescription' }).click();
  await doctor.getByLabel('Medicine').fill('Demo Medicine B');
  await doctor.getByLabel('Dose').fill('1 tablet');
  await doctor.getByLabel('How often').fill('twice daily');
  await doctor.getByLabel('Number of days').fill('0');
  await doctor.getByRole('button', { name: 'Add prescription' }).click();
  await expect(doctor.getByLabel('Number of days')).toHaveAttribute('aria-invalid', 'true'); // an impossible prescription is refused
  await doctor.getByLabel('Number of days').fill('5');
  await doctor.getByRole('button', { name: 'Add prescription' }).click();
  await expect(doctor.getByText('for 5 days')).toBeVisible();
  await doctor.getByRole('button', { name: 'Order lab test' }).click();
  await doctor.getByLabel('Test', { exact: true }).fill('Journey glucose');
  await doctor.getByLabel('Test code').fill('J-GLU');
  await doctor.getByRole('button', { name: 'Order lab test' }).click();
  await doctor.getByRole('button', { name: 'Complete visit' }).click();
  await expect(doctor.getByText('Synthetic note')).toBeVisible();

  const lab = await open('lab.sara');
  const order = lab.getByRole('listitem').filter({ hasText: name });
  await order.getByRole('button', { name: 'Sample collected' }).click();
  await lab.getByRole('button', { name: 'Waiting for a result' }).click();
  await order.getByRole('button', { name: 'Enter result' }).click();
  const result = lab.getByRole('dialog');
  await result.getByLabel('Patient number').fill('BLR-0001');
  await result.getByLabel('Result', { exact: true }).fill('130');
  await result.getByLabel('Unit').fill('mg/dL');
  await result.getByLabel('Range from').fill('70');
  await result.getByLabel('Range to').fill('100');
  await result.getByRole('button', { name: 'Save result' }).click();
  await expect(result.getByRole('alert')).toContainText('does not match'); // a sample of another patient
  await result.getByLabel('Patient number').fill(mrn);
  await result.getByRole('button', { name: 'Save result' }).click();
  await expect(result).toBeHidden();
  await doctor.reload();
  await expect(doctor.getByText('Above the range')).toBeVisible();

  const billing = await open('billing.imran');
  await billing.getByLabel('Find a patient').fill(mrn);
  await billing.getByRole('link', { name }).click();
  await billing.getByRole('button', { name: 'Create bill' }).click();
  const bill = billing.getByRole('dialog');
  await bill.getByLabel('Description').fill('Consultation');
  await bill.getByLabel('Quantity').fill('2');
  await bill.getByLabel('Price each').fill('499.50');
  await bill.getByRole('button', { name: 'Create draft bill' }).click();
  await billing.getByRole('button', { name: 'Issue bill' }).click();
  await billing.getByRole('group').getByRole('button', { name: 'Issue bill' }).click();
  for (const [amount, left] of [['400', 'Still to pay: ₹599.00'], ['599', 'Paid']] as const) {
    await billing.getByRole('button', { name: 'Record payment' }).click();
    await bill.getByLabel('Receipt number').fill(`E2E-${mrn}-${amount}`);
    await bill.getByLabel('Amount').fill(amount);
    await bill.getByRole('button', { name: 'Record payment' }).click();
    await expect(billing.getByText(left, { exact: left === 'Paid' }).first()).toBeVisible();
  }

  // Consent is withdrawn at the desk: the doctor loses access at once, and the refusal is in the audit log.
  await desk.getByRole('listitem').filter({ hasText: 'Treatment:' }).getByRole('button', { name: 'Withdraw' }).click();
  await desk.getByRole('button', { name: 'Yes, withdraw' }).click();
  await expect(desk.getByText('Treatment: not given')).toBeVisible();
  await doctor.goto(patientUrl);
  await expect(doctor.getByText('has not given treatment consent')).toBeVisible();
  const admin = await open('admin.leela');
  await admin.getByRole('link', { name: 'Audit log' }).click();
  await admin.getByLabel('Show').selectOption('denied');
  await expect(admin.getByText('No treatment consent').first()).toBeVisible();
});
