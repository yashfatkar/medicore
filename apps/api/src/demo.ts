// Walks through one patient visit against a running API. Creates demo records.
import { randomInt, randomUUID } from 'node:crypto';

const base = process.env.DEMO_BASE_URL ?? 'http://localhost:4000';
const password = process.env.DEMO_PASSWORD;
if (!password) throw new Error('Set DEMO_PASSWORD');

async function call(token: string | null, method: string, path: string, body?: object) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json', 'idempotency-key': randomUUID(),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
function expect(label: string, got: { status: number; json: any }, status: number) {
  if (got.status !== status) {
    throw new Error(`${label}: expected ${status}, got ${got.status} ${JSON.stringify(got.json?.error ?? '')}`);
  }
  console.log(`  OK  ${label} (${status}${got.json?.error ? ` ${got.json.error.code}` : ''})`);
  return got.json?.data;
}
const login = async (name: string) =>
  expect(`${name} logs in`, await call(null, 'POST', '/auth/login', { email: `${name}@blr.example.test`, password }), 200).accessToken as string;

console.log('\nLogin');
const reception = await login('reception.rohan');
const asha = await login('dr.asha');
const vikram = await login('dr.vikram');
const lab = await login('lab.sara');
const billing = await login('billing.imran');
const patient = await login('patient1');
const other = await login('patient2');
const admin = await login('admin.leela');

console.log('\nBooking');
const patientId = expect('Patient opens own account', await call(patient, 'GET', '/auth/me'), 200).patientId;
const providerId = expect('Dr Asha opens own account', await call(asha, 'GET', '/auth/me'), 200).staffId;
const start = new Date(Date.now() + randomInt(10, 20_000) * 1_800_000);
const booking = { patientId, providerId, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 1_800_000).toISOString() };
const appointment = expect('Reception books Dr Asha', await call(reception, 'POST', '/appointments', booking), 201);
expect('Second booking for the same time is refused', await call(reception, 'POST', '/appointments', booking), 409);
expect('Reception checks the patient in', await call(reception, 'POST', `/appointments/${appointment.id}/status`, { status: 'checked_in' }), 200);

console.log('\nVisit');
const visit = expect('Dr Asha starts the visit', await call(asha, 'POST', '/encounters', { appointmentId: appointment.id }), 201);
expect('Dr Asha prescribes', await call(asha, 'POST', `/encounters/${visit.id}/prescriptions`,
  { items: [{ medication: 'Demo Medicine A', dose: '1 tablet', frequency: 'once daily', durationDays: 5 }] }), 201);
const order = expect('Dr Asha orders a lab test', await call(asha, 'POST', `/encounters/${visit.id}/lab-orders`, { testCode: 'DEMO-GLU', testName: 'Demo glucose' }), 201);
expect('Lab collects the sample', await call(lab, 'POST', `/lab-orders/${order.id}/collect`), 200);
expect('Lab records the result', await call(lab, 'POST', `/lab-orders/${order.id}/results`, { patientId, valueNumeric: 95, unit: 'mg/dL', referenceLow: 70, referenceHigh: 100 }), 201);
expect('Dr Asha completes the visit', await call(asha, 'POST', `/encounters/${visit.id}/complete`), 200);

console.log('\nBilling');
const invoice = expect('Billing creates an invoice', await call(billing, 'POST', '/invoices',
  { patientId, encounterId: visit.id, lines: [{ description: 'Consultation', quantity: 1, unitPricePaise: 50_000 }] }), 201);
expect('Billing issues it', await call(billing, 'POST', `/invoices/${invoice.id}/issue`), 200);
expect('Billing records a simulated payment', await call(billing, 'POST', `/invoices/${invoice.id}/payments`, { amountPaise: 50_000, reference: `DEMO-${randomUUID()}` }), 201);

console.log('\nAccess control');
const records = `/patients/${patientId}/encounters`;
expect('Another patient cannot see the visits', await call(other, 'GET', records), 404);
expect('An unrelated doctor cannot see them', await call(vikram, 'GET', records), 404);
expect('Reception cannot see clinical records', await call(reception, 'GET', records), 403);
expect('Patient withdraws treatment consent', await call(patient, 'DELETE', `/patients/${patientId}/consents/treatment`), 204);
const blocked = await call(asha, 'GET', records);
// Always give consent back, even if the check below fails.
const restored = await call(patient, 'PUT', `/patients/${patientId}/consents/treatment`, {});
expect('Dr Asha is now blocked', blocked, 403);
expect('Patient gives consent again', restored, 200);
expect('Dr Asha can see the visits again', await call(asha, 'GET', records), 200);

console.log('\nAudit: the latest refused attempts, as the administrator sees them');
const denied = expect('Administrator opens the audit log', await call(admin, 'GET', `/audit-logs?outcome=denied&patientId=${patientId}&pageSize=3`), 200);
for (const d of denied) console.log(`      ${d.actor} | ${d.action} | ${d.reason}`);
console.log('\nDemo finished: everything behaved as expected.');
export {};
