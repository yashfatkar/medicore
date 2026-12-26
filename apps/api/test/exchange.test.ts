import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAi } from '../src/ai/client.js';
import { createAnalytics } from '../src/analytics.js';
import { createApi } from '../src/api.js';
import { createApp } from '../src/app.js';
import { seedId } from '../src/db/seed.js';
import { deliverExchanges } from '../src/exchange.js';
import { allSaved, readOutside } from '../src/fhir.js';
import { deliverMessages, messageText, queueReminders } from '../src/messages.js';
import { MAX_ATTEMPTS } from '../src/outbox.js';
import { memoryLimiter } from '../src/rate-limit.js';
import { createSandbox } from '../src/sandbox/app.js';
import { sign } from '../src/webhooks.js';
import { contract } from './contract.js';
import { appUrl, DEMO_PASSWORD, ownerUrl, rebuildDatabase } from './setup.js';

const blr = (s: string) => seedId(`BLR:${s}`);
const P1 = blr('patient1'), P2 = blr('patient2'), ASHA = blr('dr.asha');
const key = 'p'.repeat(32), webhookSecret = 'w'.repeat(32);
const logger = pino({ level: 'silent' });
let pool: pg.Pool, owner: pg.Pool, app: ReturnType<typeof createApp>, offApp: ReturnType<typeof createApp>;
let sandbox: ReturnType<typeof createSandbox>, server: Server;
let partner: { url: string; key: string; timeoutMs: number };
const tokens: Record<string, string> = {};

async function as(who: string, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, target = app) {
  tokens[who] ??= (await request(app).post('/api/v1/auth/login').send({ email: `${who}@blr.example.test`, password: DEMO_PASSWORD })).body.data.accessToken;
  const req = request(target)[method](`/api/v1${path}`).set('authorization', `Bearer ${tokens[who]}`).set('idempotency-key', randomUUID());
  return body ? req.send(body) : req;
}
const consent = (scope: string, give: boolean, patient = 'patient1', id = P1) => as(patient, give ? 'put' : 'delete', `/patients/${id}/consents/${scope}`, give ? {} : undefined);
let day = 1;
function slot() {
  let d: Date;
  do { d = new Date(Date.now() + ++day * 86_400_000); } while ([0, 6].includes(d.getUTCDay()));
  const date = d.toISOString().slice(0, 10);
  return { startsAt: `${date}T10:00:00+05:30`, endsAt: `${date}T10:30:00+05:30` };
}
async function book(patientId = P1) {
  const res = await as('reception.rohan', 'post', '/appointments', { patientId, providerId: ASHA, ...slot() });
  expect(res.status, res.text).toBe(201);
  return res.body.data.id as string;
}
const messages = async (appointment?: string) => (await owner.query('SELECT * FROM messages WHERE $1::uuid IS NULL OR appointment_id = $1 ORDER BY created_at, channel', [appointment ?? null])).rows;
const send = () => deliverMessages(pool, logger, partner);
const share = () => deliverExchanges(pool, logger, partner);
const due = (table: string) => owner.query(`UPDATE ${table} SET next_attempt_at = now() WHERE status = 'queued'`);
const wait = async (test: () => Promise<boolean>) => { for (let n = 0; n < 50 && !(await test()); n++) await new Promise((r) => setTimeout(r, 40)); };

beforeAll(async () => {
  await rebuildDatabase();
  pool = new pg.Pool({ connectionString: appUrl, max: 20 });
  owner = new pg.Pool({ connectionString: ownerUrl });
  const base = { pool, logger, analytics: createAnalytics({ logger }), ai: createAi({ logger }), limiter: memoryLimiter(), jwtSecret: 's'.repeat(40), cookieSecure: true, allowEarlyCheckIn: true };
  sandbox = createSandbox({ key });
  server = await new Promise<Server>((r) => { const s = sandbox.app.listen(0, '127.0.0.1', () => r(s)); });
  partner = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key, timeoutMs: 400 };
  app = createApp({ logger, checks: {}, api: createApi({ observe: contract, ...base, partner, webhookSecret }) });
  offApp = createApp({ logger, checks: {}, api: createApi({ observe: contract, ...base }) });
});
afterAll(async () => { server?.close(); await pool?.end(); await owner?.end(); });
beforeEach(async () => {
  sandbox.state.mode = 'ok';
  sandbox.messages.clear();
  await owner.query('DELETE FROM messages; DELETE FROM record_exchanges');
});

describe('messages', () => {
  it('are created only with consent, and never contain private details', async () => {
    expect(await messages(await book())).toHaveLength(0);
    await consent('notifications', true);
    await owner.query(`UPDATE patients SET phone = '+91 98765 00001' WHERE id = $1`, [P1]);
    const id = await book();
    expect((await messages(id)).map((m) => [m.channel, m.kind, m.status])).toEqual([['email', 'booked', 'queued'], ['sms', 'booked', 'queued']]);
    expect(await send()).toMatchObject({ sent: 2, failed: 0 });
    const got = [...sandbox.messages.values()];
    expect(got.map((m) => m.to).sort()).toEqual(['+91 98765 00001', 'patient1@blr.example.test']);
    for (const m of got) {
      expect(m.text).toMatch(/MediCore Demo Bangalore is on .+ at 10:00|10:00/);
      expect(`${m.subject} ${m.text}`).not.toMatch(/Asha|Cardiology|Test Patient|BLR-/);
    }
    expect(JSON.stringify(await messages(id))).not.toMatch(/98765|@blr/); // no address in the table
  });

  it('is not saved when the booking fails', async () => {
    const times = slot();
    const body = { patientId: P1, providerId: ASHA, ...times };
    await as('reception.rohan', 'post', '/appointments', body);
    const before = (await messages()).length;
    expect((await as('reception.rohan', 'post', '/appointments', body)).status).toBe(409);
    expect(await messages()).toHaveLength(before);
  });

  it('checks again before sending: consent, time and status', async () => {
    const [cancelled, moved] = [await book(), await book()];
    await as('patient1', 'post', `/appointments/${cancelled}/status`, { status: 'cancelled' });
    await as('patient1', 'post', `/appointments/${moved}/reschedule`, slot());
    await send();
    const look = async (id: string) => (await messages(id)).filter((m) => m.channel === 'email').map((m) => [m.kind, ['sent', 'delivered'].includes(m.status) ? 'sent' : m.status, m.note]);
    expect(await look(cancelled)).toEqual([['booked', 'skipped', 'out_of_date'], ['cancelled', 'sent', null]]);
    expect(await look(moved)).toEqual([['booked', 'skipped', 'out_of_date'], ['moved', 'sent', null]]);
    const id = await book();
    await consent('notifications', false);
    sandbox.messages.clear();
    await send();
    expect((await messages(id)).map((m) => m.note)).toEqual(['no_consent', 'no_consent']);
    expect(sandbox.messages.size).toBe(0);
    await consent('notifications', true);
  });

  it('waits during a breakdown and sends later, once', async () => {
    sandbox.state.mode = 'down';
    const calls = sandbox.state.calls;
    const id = await book();
    expect(await send()).toMatchObject({ sent: 0, retried: 1 });
    expect(sandbox.state.calls - calls).toBe(1); // stops the round and does not push harder
    const first = (await messages(id)).find((m) => m.attempts === 1)!;
    expect(first).toMatchObject({ status: 'queued', note: 'answer_503' });
    expect(+first.next_attempt_at).toBeGreaterThan(Date.now() + 5000);
    sandbox.state.mode = 'ok';
    await due('messages');
    expect(await send()).toMatchObject({ sent: 2 });
    expect(sandbox.messages.size).toBe(2);
  });

  it('treats a slow answer as a failure', async () => {
    sandbox.state.mode = 'slow';
    const id = await book();
    await send();
    expect((await messages(id)).map((m) => m.note)).toContain('too_slow');
  });

  it('does not send twice when a worker stops halfway, or with several workers', async () => {
    const id = await book();
    await Promise.all([send(), send(), send()]);
    expect(sandbox.messages.size).toBe(2);
    // As if the worker stopped after sending, but before it noted the result.
    await owner.query(`UPDATE messages SET status = 'sending', locked_until = now() - interval '1 second' WHERE appointment_id = $1`, [id]);
    await send();
    expect(sandbox.messages.size).toBe(2);
    expect((await messages(id)).every((m) => m.attempts === 2 && ['sent', 'delivered'].includes(m.status))).toBe(true);
  });

  it('gives up at the end, and the administrator can send again', async () => {
    sandbox.state.mode = 'down';
    const id = await book();
    await owner.query('UPDATE messages SET attempts = $1', [MAX_ATTEMPTS - 1]);
    await send();
    const failed = (await messages(id)).find((m) => m.status === 'failed');
    expect(failed).toBeTruthy();
    expect((await as('reception.rohan', 'post', `/messages/${failed.id}/retry`)).status).toBe(403);
    sandbox.state.mode = 'ok';
    expect((await as('admin.leela', 'post', `/messages/${failed.id}/retry`)).status).toBe(200);
    expect((await as('admin.leela', 'post', `/messages/${failed.id}/retry`)).status).toBe(409);
    await send();
    expect(sandbox.messages.has(failed.id)).toBe(true);
    const list = await as('admin.leela', 'get', '/messages');
    expect(list.body.waiting.count).toBe(0);
    expect(list.text).not.toMatch(/patient|98765|@/i);
  });

  it('creates one reminder, and a new one after a move', async () => {
    const id = await book();
    await owner.query('DELETE FROM messages');
    const soon = async (hours: number) => owner.query(`UPDATE appointments SET starts_at = now() + make_interval(hours => $2), ends_at = now() + make_interval(hours => $2, mins => 30),
      created_at = now() - interval '5 days' WHERE id = $1`, [id, hours]);
    await soon(30);
    expect(await queueReminders(pool)).toBe(0);
    await soon(20);
    expect((await Promise.all([queueReminders(pool), queueReminders(pool)])).reduce((a, b) => a + b)).toBe(2); // email and SMS
    expect(await queueReminders(pool)).toBe(0);
    await soon(10);
    expect(await queueReminders(pool)).toBe(2);
    await send();
    expect((await messages(id)).filter((m) => m.note === 'out_of_date')).toHaveLength(2);
    await as('patient1', 'post', `/appointments/${id}/status`, { status: 'cancelled' });
  });

  it('tells the next patient about a free time, without giving it to the first one again', async () => {
    await consent('notifications', true, 'patient2', P2);
    const id = await book();
    const date = (await owner.query(`SELECT (starts_at AT TIME ZONE 'Asia/Kolkata')::date::text d FROM appointments WHERE id = $1`, [id])).rows[0].d;
    const w = await as('patient2', 'post', '/waitlist', { patientId: P2, providerId: ASHA, fromDate: date, toDate: date });
    await as('patient1', 'post', `/appointments/${id}/status`, { status: 'cancelled' });
    await send();
    const mail = [...sandbox.messages.values()].find((m) => m.to.startsWith('patient2'))!;
    expect(mail.text).toMatch(/A time is free .+ kept for you until/);
    await as('patient2', 'post', `/waitlist/${w.body.data.id}/accept`);
    await send();
    expect([...sandbox.messages.values()].filter((m) => m.to.startsWith('patient2')).map((m) => m.subject)).toEqual(['A time has become free', 'Your appointment is booked']);
  });

  it('has a text for every kind', () => {
    for (const k of ['booked', 'moved', 'cancelled', 'reminder', 'waitlist_offer'] as const) expect(messageText(k, 'H', 'T', 'U').text).toMatch(/H .*T/);
  });
});

describe('delivery reports', () => {
  const post = (body: string, signature?: string) => {
    const r = request(app).post('/api/v1/webhooks/messages').set('content-type', 'application/json');
    if (signature) r.set('x-signature', signature);
    return r.send(body);
  };
  const signed = (body: string, time = Math.floor(Date.now() / 1000), secret = webhookSecret) => `t=${time},v1=${sign(secret, time, body)}`;

  it('refuses a missing, wrong, old or changed signature', async () => {
    const body = JSON.stringify({ messageId: randomUUID(), status: 'delivered' });
    const old = Math.floor(Date.now() / 1000) - 600;
    for (const s of [undefined, 'nonsense', signed(body, undefined, 'x'.repeat(32)), signed(body, old), signed(body.replace('delivered', 'undelivered'))]) {
      expect((await post(body, s)).status).toBe(401);
    }
    expect((await request(offApp).post('/api/v1/webhooks/messages').set('x-signature', signed(body)).send(body)).status).toBe(401);
    expect((await post('{bad', signed('{bad'))).status).toBe(400);
    expect((await post(body, signed(body))).status).toBe(204); // unknown message: accepted, changes nothing
  });

  it('records the report once, also when it is repeated or contradicts itself', async () => {
    const id = await book();
    await send();
    const m = (await messages(id))[0];
    await owner.query(`UPDATE messages SET status = 'sent' WHERE id = $1`, [m.id]);
    const [yes, no] = ['delivered', 'undelivered'].map((status) => JSON.stringify({ messageId: m.id, status }));
    for (const b of [yes, yes, no]) expect((await post(b!, signed(b!))).status).toBe(204);
    expect((await messages(id))[0].status).toBe('delivered');
    const never = await book();
    const waiting = JSON.stringify({ messageId: (await messages(never))[0].id, status: 'delivered' });
    await post(waiting, signed(waiting));
    expect((await messages(never))[0].status).toBe('queued'); // cannot be delivered before it was sent
  });
});

describe('sharing records', () => {
  const ask = (who = 'dr.asha', id = P1, target = app) => as(who, 'post', `/patients/${id}/exchanges`, { reason: 'Second opinion' }, target);

  it('needs the doctor of the patient and the consent to share', async () => {
    const refused = await ask();
    expect([refused.status, refused.body.error.code]).toEqual([403, 'SHARING_CONSENT_REQUIRED']);
    expect((await owner.query(`SELECT reason FROM audit_logs WHERE action = 'exchange.request' ORDER BY id DESC LIMIT 1`)).rows[0].reason).toBe('no_sharing_consent');
    await consent('data_sharing', true);
    for (const [who, status] of [['reception.rohan', 403], ['nurse.meera', 403], ['patient1', 403], ['admin.leela', 403], ['dr.vikram', 404]] as const) expect((await ask(who)).status, who).toBe(status);
    expect((await ask('dr.asha', P1, offApp)).body.error.code).toBe('EXCHANGE_OFF');
    expect((await ask()).status).toBe(201);
    expect((await ask()).status).toBe(409); // already waiting
  });

  it('sends valid FHIR with only the needed data, and a repeat creates no copies', async () => {
    await ask();
    expect(await share()).toMatchObject({ sent: 1 });
    const own = [...sandbox.store.values()].filter((r) => !r.id.startsWith('partner-'));
    const patient = own.find((r) => r.resourceType === 'Patient')!;
    expect(patient).toEqual({ resourceType: 'Patient', id: P1, identifier: [{ system: 'https://medicore.example.test/ids/BLR/mrn', value: 'BLR-0001' }], name: [{ text: 'Test Patient One' }], gender: 'female', birthDate: '1985-04-12' });
    expect(own.find((r) => r.id === blr('labr'))).toMatchObject({ resourceType: 'Observation', status: 'final', valueQuantity: { value: 92, unit: 'mg/dL' },
      subject: { reference: `Patient/${P1}` }, encounter: { reference: `Encounter/${blr('encounter')}` }, referenceRange: [{ low: { value: 70, unit: 'mg/dL' } }] });
    expect(own.find((r) => r.id === blr('encounter'))).toMatchObject({ status: 'finished', class: { code: 'AMB' }, period: { start: '2026-12-01T04:32:00.000Z' } });
    expect(own.find((r) => r.id === blr('appt'))).toMatchObject({ resourceType: 'Appointment', status: 'fulfilled' });
    expect(JSON.stringify(own)).not.toMatch(/Synthetic demo note|Demo Medicine|Demo diagnosis|98765|check-up/);
    const size = sandbox.store.size;
    await ask();
    await share();
    expect(sandbox.store.size).toBe(size);
    const list = (await as('patient1', 'get', `/patients/${P1}/exchanges`)).body.data; // the patient can see it
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ status: 'sent', requestedBy: 'Dr Asha Demo', sentCounts: { Patient: 1, Encounter: 1, Observation: 1 } });
  });

  it('sends only the corrected value', async () => {
    const id = randomUUID();
    await owner.query(`INSERT INTO lab_results (id, hospital_id, lab_order_id, patient_id, value_numeric, unit, corrects_id, recorded_by)
      VALUES ($1, $2, $3, $4, 95, 'mg/dL', $5, $6)`, [id, blr('hospital'), blr('lab'), P1, blr('labr'), blr('lab.sara')]);
    sandbox.store.delete(`Observation/${blr('labr')}`);
    await ask();
    await share();
    expect(sandbox.store.get(`Observation/${id}`)).toMatchObject({ status: 'corrected', valueQuantity: { value: 95 } });
    expect(sandbox.store.has(`Observation/${blr('labr')}`)).toBe(false);
  });

  it('waits when the partner is down, and stops when consent is withdrawn meanwhile', async () => {
    sandbox.state.mode = 'down';
    await ask();
    expect(await share()).toMatchObject({ retried: 1 });
    await consent('data_sharing', false);
    sandbox.state.mode = 'ok';
    await due('record_exchanges');
    expect(await share()).toMatchObject({ skipped: 1, sent: 0 });
    expect((await as('dr.asha', 'get', `/patients/${P1}/exchanges`)).body.data[0]).toMatchObject({ status: 'skipped', note: 'no_consent' });
    await consent('data_sharing', true);
  });

  it('believes a success only when every record is confirmed', () => {
    const answer = (...s: string[]) => ({ resourceType: 'Bundle', type: 'transaction-response', entry: s.map((status) => ({ response: { status } })) });
    expect(allSaved(answer('201 Created', '200 OK'), 2)).toBe(true);
    expect(allSaved(answer('201 Created'), 2)).toBe(false);
    expect(allSaved(answer('201 Created', '422 Error'), 2)).toBe(false);
    expect(allSaved({ hello: 1 }, 0)).toBe(false);
  });

  it('is all or nothing at the partner, and needs the key', async () => {
    const bundle = { resourceType: 'Bundle', type: 'transaction', entry: [
      { resource: { resourceType: 'Patient', id: 'x1', identifier: [{}] }, request: { method: 'PUT', url: 'Patient/x1' } },
      { resource: { resourceType: 'Encounter', id: 'x2', status: 'finished', class: {}, subject: { reference: 'Patient/nobody' } }, request: { method: 'PUT', url: 'Encounter/x2' } }] };
    const post = (k: string) => request(sandbox.app).post('/fhir').set('authorization', `Bearer ${k}`).send(bundle);
    expect((await post('wrong')).status).toBe(401);
    expect((await post(key)).status).toBe(422);
    expect(sandbox.store.has('Patient/x1')).toBe(false);
  });
});

describe('results from another hospital', () => {
  const path = `/patients/${P1}/outside-results`;
  it('shows them to the treating doctor, with consent only', async () => {
    const res = await as('dr.asha', 'get', path);
    expect(res.body.data).toMatchObject({ leftOut: 0, results: [{ name: 'Demo cholesterol', value: '182 mg/dL', range: '125 mg/dL to 200 mg/dL', from: 'Partner Demo Hospital' }, { name: 'Demo vitamin D' }] });
    expect((await as('dr.vikram', 'get', path)).status).toBe(404);
    expect((await as('reception.rohan', 'get', path)).status).toBe(403);
    await consent('data_sharing', false);
    expect((await as('dr.asha', 'get', path)).body.error.code).toBe('SHARING_CONSENT_REQUIRED');
    await consent('data_sharing', true);
  });
  it('explains a breakdown without details', async () => {
    sandbox.state.mode = 'down';
    const res = await as('dr.asha', 'get', path);
    expect([res.status, res.body.error.code]).toEqual([503, 'PARTNER_UNAVAILABLE']);
    expect(res.text).not.toMatch(/127\.0\.0\.1|Simulated/);
  });
  it('leaves out other patients and unclear data', () => {
    const o = (more: object) => ({ resource: { resourceType: 'Observation', id: 'a', status: 'final', subject: { identifier: { system: 's', value: 'M1' } }, code: { text: 'Test' }, effectiveDateTime: '2026-01-01', valueString: 'ok', ...more } });
    const read = readOutside({ resourceType: 'Bundle', type: 'searchset', entry: [o({}), o({ subject: { identifier: { system: 's', value: 'M2' } } }), o({ subject: { identifier: { system: 'other', value: 'M1' } } }),
      o({ status: 'entered-in-error' }), o({ effectiveDateTime: 'never' }), o({ valueString: undefined }), { resource: null }] }, 's', 'M1');
    expect(read).toMatchObject({ leftOut: 6, results: [{ value: 'ok' }] });
    expect(readOutside('<html>', 's', 'M1')).toBeNull();
  });
});

it('receives the delivery report from the sandbox', async () => {
  // The sandbox calls the real address here, with a real signature.
  const s = await new Promise<Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const real = createSandbox({ key, webhookSecret, reportDelayMs: 5, webhookUrl: `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/v1/webhooks/messages` });
  const rs = await new Promise<Server>((r) => { const x = real.app.listen(0, '127.0.0.1', () => r(x)); });
  await owner.query(`UPDATE patients SET phone = '+91 98765 00000' WHERE id = $1`, [P1]); // an unreachable phone
  const id = await book();
  await deliverMessages(pool, logger, { ...partner, url: `http://127.0.0.1:${(rs.address() as AddressInfo).port}` });
  await wait(async () => (await messages(id)).every((m) => ['delivered', 'failed'].includes(m.status)));
  expect((await messages(id)).map((m) => [m.channel, m.status, m.note])).toEqual([['email', 'delivered', null], ['sms', 'failed', 'not_delivered']]);
  s.close(); rs.close();
});
