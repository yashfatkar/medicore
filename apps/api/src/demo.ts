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
// A random week in the coming year, so the demo can be repeated.
const from = new Date(Date.now() + randomInt(3, 350) * 86_400_000).toISOString().slice(0, 10);
// Someone may have withdrawn it on screen before.
expect('Patient agrees to treatment', await call(patient, 'PUT', `/patients/${patientId}/consents/treatment`, {}), 200);
expect('Patient agrees to messages', await call(patient, 'PUT', `/patients/${patientId}/consents/notifications`, {}), 200);
const free = expect('Reception looks up free slots', await call(reception, 'GET', `/providers/${providerId}/availability?from=${from}&days=7`), 200);
if (free.slots.length < 2) throw new Error('No free slots in this week. Run the demo again.');
const pick = randomInt(0, free.slots.length - 1);
const [slot, laterSlot] = [free.slots[pick], free.slots[pick + 1]];
console.log(`      ${free.slots.length} free slots, for example ${slot.localStart} (${free.timeZone})`);
const booking = { patientId, providerId, startsAt: slot.startsAt, endsAt: slot.endsAt };
const appointment = expect('Reception books Dr Asha', await call(reception, 'POST', '/appointments', booking), 201);
expect('Second booking for the same time is refused', await call(reception, 'POST', '/appointments', booking), 409);
expect('Reception checks the patient in', await call(reception, 'POST', `/appointments/${appointment.id}/status`, { status: 'checked_in' }), 200);

const { mrn } = expect('Lab label is printed from the patient record', await call(reception, 'GET', `/patients/${patientId}`), 200);

console.log('\nVisit');
const visit = expect('Dr Asha starts the visit', await call(asha, 'POST', '/encounters', { appointmentId: appointment.id }), 201);
expect('Dr Asha prescribes', await call(asha, 'POST', `/encounters/${visit.id}/prescriptions`,
  { items: [{ medication: 'Demo Medicine A', dose: '1 tablet', frequency: 'once daily', durationDays: 5 }] }), 201);
const order = expect('Dr Asha orders a lab test', await call(asha, 'POST', `/encounters/${visit.id}/lab-orders`, { testCode: 'DEMO-GLU', testName: 'Demo glucose' }), 201);
expect('Lab collects the sample', await call(lab, 'POST', `/lab-orders/${order.id}/collect`), 200);
expect('Lab records the result', await call(lab, 'POST', `/lab-orders/${order.id}/results`, { labelMrn: mrn, valueNumeric: 95, unit: 'mg/dL', referenceLow: 70, referenceHigh: 100 }), 201);
expect('Dr Asha completes the visit', await call(asha, 'POST', `/encounters/${visit.id}/complete`), 200);

console.log('\nBilling');
const invoice = expect('Billing creates an invoice', await call(billing, 'POST', '/invoices',
  { patientId, encounterId: visit.id, lines: [{ description: 'Consultation', quantity: 1, unitPricePaise: 50_000 }] }), 201);
expect('Billing issues it', await call(billing, 'POST', `/invoices/${invoice.id}/issue`), 200);
expect('Billing records a simulated payment', await call(billing, 'POST', `/invoices/${invoice.id}/payments`, { amountPaise: 50_000, reference: `DEMO-${randomUUID()}` }), 201);

console.log('\nWaiting list');
const otherId = expect('Second patient opens own account', await call(other, 'GET', '/auth/me'), 200).patientId;
for (const status of ['waiting', 'offered']) { // clean up after an interrupted demo
  for (const old of (await call(other, 'GET', `/waitlist?status=${status}`)).json.data) await call(other, 'DELETE', `/waitlist/${old.id}`);
}
const later = { patientId, providerId, startsAt: laterSlot.startsAt, endsAt: laterSlot.endsAt };
const second = expect('Reception books the next slot', await call(reception, 'POST', '/appointments', later), 201);
const day = laterSlot.localStart.slice(0, 10);
const waiting = expect('Second patient joins the waiting list', await call(other, 'POST', '/waitlist', { patientId: otherId, providerId, fromDate: day, toDate: day }), 201);
expect('First patient cancels', await call(patient, 'POST', `/appointments/${second.id}/status`, { status: 'cancelled' }), 200);
const offers = expect('Second patient checks for offers', await call(other, 'GET', '/waitlist?status=offered'), 200);
if (offers[0]?.id !== waiting.id) throw new Error('The freed slot was not offered');
expect('Nobody else can take the held slot', await call(reception, 'POST', '/appointments', later), 409);
expect('Second patient accepts the offer', await call(other, 'POST', `/waitlist/${waiting.id}/accept`), 200);

console.log('\nOther hospital and messages');
expect('Patient agrees to share records', await call(patient, 'PUT', `/patients/${patientId}/consents/data_sharing`, {}), 200);
const exchange = await call(asha, 'POST', `/patients/${patientId}/exchanges`, { reason: 'Demo: second opinion' });
if (exchange.json?.error?.code === 'EXCHANGE_OFF') console.log('  --  Switched off. Add PARTNER_KEY and WEBHOOK_SECRET to .env');
else {
  if (exchange.json?.error?.code !== 'ALREADY_WAITING') expect('Dr Asha sends the records', exchange, 201);
  const until = async (label: string, test: () => Promise<boolean>) => {
    for (let n = 0; n < 45; n++) { if (await test()) { console.log(`  OK  ${label}`); return; } await new Promise((r) => setTimeout(r, 1000)); }
    throw new Error(`${label}: not within 45 seconds. Look at: docker compose logs worker`);
  };
  await until('The worker delivers them to the other hospital', async () => (await call(asha, 'GET', `/patients/${patientId}/exchanges?pageSize=1`)).json.data[0].status === 'sent');
  const elsewhere = expect('Dr Asha reads results from the other hospital', await call(asha, 'GET', `/patients/${patientId}/outside-results`), 200);
  console.log(`      ${elsewhere.results.length} results, for example ${elsewhere.results[0]?.name}: ${elsewhere.results[0]?.value}`);
  await until('All messages have left the queue', async () => (await call(admin, 'GET', '/messages')).json.waiting.count === 0);
}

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
