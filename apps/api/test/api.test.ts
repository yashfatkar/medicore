import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createAi } from '../src/ai/client.js';
import { createAnalytics } from '../src/analytics.js';
import { createApi } from '../src/api.js';
import { createApp } from '../src/app.js';
import { seedId } from '../src/db/seed.js';
import { memoryLimiter } from '../src/rate-limit.js';
import { expireOffers, freeSlots } from '../src/scheduling.js';
import { contract } from './contract.js';
import { appUrl, DEMO_PASSWORD, ownerUrl, rebuildDatabase } from './setup.js';

const jwtSecret = 'test-secret-test-secret-test-secret';
const blr = (s: string) => seedId(`BLR:${s}`);
const pun = (s: string) => seedId(`PUN:${s}`);
const P1 = blr('patient1'), P2 = blr('patient2'), P3 = blr('patient3');
const ASHA = blr('dr.asha'), VIKRAM = blr('dr.vikram');

let pool: pg.Pool, owner: pg.Pool, app: ReturnType<typeof createApp>;
const tokens: Record<string, string> = {};
// Stands in for the Python service, which has its own tests.
const python = { calls: [] as { path: string; key: unknown; body: string }[], answer: (_path: string): [number, unknown] => [200, { ok: true }], delay: 0 };
let fakePython: Server;
let analytics: ReturnType<typeof createAnalytics>;
const login = (email: string, password = DEMO_PASSWORD) => request(app).post('/api/v1/auth/login').send({ email, password });

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
async function as(who: string, method: Method, path: string, body?: object, key?: string) {
  const email = who.includes('@') ? who : `${who}@blr.example.test`;
  tokens[email] ??= (await login(email)).body.data.accessToken;
  const req = request(app)[method](`/api/v1${path}`).set('authorization', `Bearer ${tokens[email]}`);
  if (key) req.set('idempotency-key', key);
  return body ? req.send(body) : req;
}
let day = 1;
/** 10:00 to 10:30 in Bangalore on a new weekday each time. */
function slot(from = '10:00', to = '10:30') {
  let date: Date;
  do { date = new Date(Date.now() + ++day * 86_400_000); } while ([0, 6].includes(date.getUTCDay()));
  const d = date.toISOString().slice(0, 10);
  return { startsAt: `${d}T${from}:00+05:30`, endsAt: `${d}T${to}:00+05:30` };
}
const dateOf = (s: { startsAt: string }) => s.startsAt.slice(0, 10);
async function book(patientId = P1, providerId = ASHA, times = slot()) {
  const res = await as('reception.rohan', 'post', '/appointments', { patientId, providerId, ...times }, randomUUID());
  expect(res.status, res.text).toBe(201);
  return res.body.data.id as string;
}
async function startVisit(patientId = P1) {
  const appointmentId = await book(patientId);
  await as('reception.rohan', 'post', `/appointments/${appointmentId}/status`, { status: 'checked_in' });
  const res = await as('dr.asha', 'post', '/encounters', { appointmentId });
  expect(res.status, res.text).toBe(201);
  return { appointmentId, id: res.body.data.id as string };
}
const lastAudit = async (action: string) => (await owner.query(
  'SELECT * FROM audit_logs WHERE action = $1 ORDER BY id DESC LIMIT 1', [action])).rows[0];

beforeAll(async () => {
  await rebuildDatabase();
  pool = new pg.Pool({ connectionString: appUrl, max: 20 });
  owner = new pg.Pool({ connectionString: ownerUrl });
  const logger = pino({ level: 'silent' });
  fakePython = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      python.calls.push({ path: req.url!, key: req.headers['x-analytics-key'], body });
      const [status, json] = python.answer(req.url!);
      setTimeout(() => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); }, python.delay);
    });
  });
  await new Promise<void>((r) => fakePython.listen(0, '127.0.0.1', r));
  const port = (fakePython.address() as { port: number }).port;
  analytics = createAnalytics({ url: `http://127.0.0.1:${port}`, key: 'k'.repeat(32), logger, timeoutMs: 300 });
  app = createApp({ logger, checks: {}, api: createApi({ observe: contract, analytics, ai: createAi({ logger }), pool, logger, limiter: memoryLimiter(), jwtSecret, cookieSecure: true, allowEarlyCheckIn: true }) });
});
afterAll(async () => { fakePython?.close(); await pool?.end(); await owner?.end(); });

describe('login and sessions', () => {
  it('logs in and describes the user', async () => {
    const res = await login('dr.asha@blr.example.test');
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']![0]).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    const me = await as('dr.asha', 'get', '/auth/me');
    expect(me.body.data).toMatchObject({ roles: ['doctor'], staffId: ASHA, patientId: null });
    expect(me.text).not.toMatch(/scrypt/);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const a = await login('dr.asha@blr.example.test', 'wrong');
    const b = await login('nobody@blr.example.test', 'wrong');
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(a.body.error.code).toBe(b.body.error.code);
  });

  it('blocks repeated guesses, even with the right password afterwards', async () => {
    const email = 'patient3@pun.example.test';
    for (let i = 0; i < 10; i++) await login(email, 'wrong');
    expect((await login(email)).status).toBe(429);
  });

  it('refuses missing, forged and expired tokens', async () => {
    const forged = await new SignJWT({ sid: randomUUID() }).setProtectedHeader({ alg: 'HS256' }).setSubject(randomUUID())
      .setIssuer('medicore').setAudience('medicore-api').setExpirationTime('1h').sign(new TextEncoder().encode('x'.repeat(40)));
    const { sid, sub } = JSON.parse(Buffer.from((await login('dr.asha@blr.example.test')).body.data.accessToken.split('.')[1], 'base64url').toString());
    const expired = await new SignJWT({ sid }).setProtectedHeader({ alg: 'HS256' }).setSubject(sub)
      .setIssuer('medicore').setAudience('medicore-api').setExpirationTime(1).sign(new TextEncoder().encode(jwtSecret));
    for (const header of ['', 'Bearer nonsense', `Bearer ${forged}`, `Bearer ${expired}`]) {
      expect((await request(app).get('/api/v1/auth/me').set('authorization', header)).status).toBe(401);
    }
  });

  it('makes logout work at once', async () => {
    const res = await login('patient2@blr.example.test');
    const auth = { authorization: `Bearer ${res.body.data.accessToken}` };
    expect((await request(app).post('/api/v1/auth/logout').set(auth)).status).toBe(204);
    expect((await request(app).get('/api/v1/auth/me').set(auth)).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/refresh').set('cookie', res.headers['set-cookie']![0]!)).status).toBe(401);
  });

  it('replaces the refresh token, and ends the session if an old one is reused', async () => {
    const first = (await login('patient2@blr.example.test')).headers['set-cookie']![0]!;
    const refresh = (cookie: string) => request(app).post('/api/v1/auth/refresh').set('cookie', cookie);
    const second = await refresh(first);
    expect(second.status).toBe(200);
    expect((await refresh(first)).status).toBe(401); // reuse
    expect((await refresh(second.headers['set-cookie']![0]!)).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set('authorization', `Bearer ${second.body.data.accessToken}`)).status).toBe(401);
  });

  it('locks out a deactivated staff member immediately', async () => {
    const email = 'temp.nurse@blr.example.test', password = 'a-long-password';
    const staff = await as('admin.leela', 'post', '/staff', { email, password, fullName: 'Temp Nurse', role: 'nurse' });
    expect(staff.status, staff.text).toBe(201);
    const auth = { authorization: `Bearer ${(await login(email, password)).body.data.accessToken}` };
    expect((await request(app).get('/api/v1/auth/me').set(auth)).status).toBe(200);
    await as('admin.leela', 'patch', `/staff/${staff.body.data.id}`, { isActive: false });
    expect((await request(app).get('/api/v1/auth/me').set(auth)).status).toBe(401);
    expect((await login(email, password)).status).toBe(401);
  });
});

describe('who may see what', () => {
  // The seed gives patient 1 a finished visit with Dr Asha (Cardiology).
  const everyone = ['patient1', 'patient2', 'reception.rohan', 'dr.asha', 'dr.vikram', 'nurse.meera', 'lab.sara', 'billing.imran', 'admin.leela', 'dr.asha@pun.example.test'];
  it.each([
    ['profile', `/patients/${P1}`, ['patient1', 'reception.rohan', 'dr.asha', 'billing.imran']],
    ['visits', `/patients/${P1}/encounters`, ['patient1', 'dr.asha']],
    ['one visit', `/encounters/${blr('encounter')}`, ['patient1', 'dr.asha']],
    ['prescriptions', `/patients/${P1}/prescriptions`, ['patient1', 'dr.asha']],
    ['lab work', `/patients/${P1}/lab-orders`, ['patient1', 'dr.asha', 'lab.sara']],
    ['invoices', `/patients/${P1}/invoices`, ['patient1', 'billing.imran']],
    ['consents', `/patients/${P1}/consents`, ['patient1', 'reception.rohan']],
    ['audit log', '/audit-logs', ['admin.leela']],
  ])('%s', async (_name, path, allowed) => {
    const got: string[] = [];
    for (const who of everyone) {
      const { status } = await as(who, 'get', path);
      expect([200, 403, 404], `${who} ${path}`).toContain(status);
      if (status === 200) got.push(who);
    }
    expect(got).toEqual(everyone.filter((w) => allowed.includes(w)));
  });

  it('answers the same for a forbidden and a non-existent patient, and records the attempt', async () => {
    const real = await as('patient2', 'get', `/patients/${P1}`);
    const fake = await as('patient2', 'get', `/patients/${randomUUID()}`);
    expect([real.status, real.body.error.message]).toEqual([fake.status, fake.body.error.message]);
    await as('dr.vikram', 'get', `/patients/${P1}/encounters`);
    expect(await lastAudit('encounter.list')).toMatchObject({ outcome: 'denied', reason: 'no_relationship', patient_id: P1, actor_user_id: blr('user:dr.vikram') });
    await as('billing.imran', 'get', `/patients/${P1}/encounters`);
    expect(await lastAudit('encounter.list')).toMatchObject({ outcome: 'denied', reason: 'role_not_allowed' });
  });

  it('opens records to the nurse of the department only once the patient is treated there', async () => {
    expect((await as('nurse.meera', 'get', `/patients/${P3}/encounters`)).status).toBe(404);
    const id = await book(P3, VIKRAM);
    expect((await as('nurse.meera', 'get', `/patients/${P3}/encounters`)).status).toBe(200);
    await as('reception.rohan', 'post', `/appointments/${id}/status`, { status: 'cancelled' });
    expect((await as('nurse.meera', 'get', `/patients/${P3}/encounters`)).status).toBe(404);
  });

  it('limits patient and appointment lists to what each person may see', async () => {
    const ids = async (who: string, path: string) => (await as(who, 'get', path)).body.data.map((r: { id: string }) => r.id);
    expect(await ids('dr.vikram', '/patients')).not.toContain(P1);
    expect(await ids('dr.asha', '/patients')).toContain(P1);
    expect((await ids('reception.rohan', '/patients')).length).toBeGreaterThanOrEqual(3);
    expect(await ids('reception.rohan@pun.example.test', '/patients')).not.toContain(P1);
    expect(await ids('patient2', `/appointments?patientId=${P1}`)).toEqual([]);
    const mine = (await as('patient1', 'get', '/appointments')).body.data;
    expect(new Set(mine.map((a: { patientId: string }) => a.patientId))).toEqual(new Set([P1]));
  });
});

describe('consent', () => {
  it('blocks clinical records as soon as consent is withdrawn, but not the patient', async () => {
    const path = `/patients/${P1}/encounters`;
    expect((await as('patient1', 'delete', `/patients/${P1}/consents/treatment`)).status).toBe(204);
    const blocked = await as('dr.asha', 'get', path);
    expect([blocked.status, blocked.body.error.code]).toEqual([403, 'CONSENT_REQUIRED']);
    expect(await lastAudit('encounter.list')).toMatchObject({ outcome: 'denied', reason: 'no_active_consent', patient_id: P1 });
    expect((await as('lab.sara', 'get', `/patients/${P1}/lab-orders`)).status).toBe(403);
    expect((await as('lab.sara', 'get', '/lab-orders?status=resulted')).body.data).toEqual([]);
    expect((await as('patient1', 'get', path)).status).toBe(200);
    expect((await as('patient1', 'put', `/patients/${P1}/consents/treatment`, {})).status).toBe(200);
    expect((await as('dr.asha', 'get', path)).status).toBe(200);
  });

  it('treats an expired consent as no consent', async () => {
    await owner.query(`UPDATE consents SET granted_at = now() - interval '2 days', expires_at = now() - interval '1 day'
      WHERE patient_id = $1 AND revoked_at IS NULL`, [P1]);
    expect((await as('dr.asha', 'get', `/patients/${P1}/encounters`)).status).toBe(403);
    expect((await as('patient1', 'put', `/patients/${P1}/consents/treatment`, {})).status).toBe(200);
  });

  it('does not let a patient change the consent of another patient', async () => {
    expect((await as('patient2', 'delete', `/patients/${P1}/consents/treatment`)).status).toBe(404);
  });
});

describe('registration and staff', () => {
  const body = { fullName: 'New Patient', dateOfBirth: '1990-02-28', sex: 'male', treatmentConsent: false };
  it('gives every patient a different number, even at the same moment', async () => {
    const all = await Promise.all(Array.from({ length: 8 }, () => as('reception.rohan', 'post', '/patients', body)));
    expect(all.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(new Set(all.map((r) => r.body.data.mrn)).size).toBe(8);
    expect(all[0]!.body.data).toMatchObject({ dateOfBirth: '1990-02-28', mrn: expect.stringMatching(/^BLR-P\d{6}$/) });
  });
  it('explains invalid input and refuses unknown fields', async () => {
    const res = await as('reception.rohan', 'post', '/patients', { ...body, dateOfBirth: '1990-02-31', hospitalId: pun('hospital') });
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { field: string }) => d.field)).toContain('dateOfBirth');
    expect((await as('reception.rohan', 'get', '/patients/not-an-id')).status).toBe(400);
  });
  it('updates only the fields that were sent', async () => {
    await as('reception.rohan', 'patch', `/patients/${P2}`, { phone: '+91 98765 00000' });
    const res = await as('reception.rohan', 'patch', `/patients/${P2}`, { fullName: 'Test Patient Two B' });
    expect(res.body.data).toMatchObject({ fullName: 'Test Patient Two B', phone: '+91 98765 00000' });
  });
  it('lets only an administrator change working hours, and refuses overlaps', async () => {
    const path = `/providers/${ASHA}/schedule`;
    const h = (starts: string, ends: string) => ({ weekday: 1, starts, ends });
    expect((await as('reception.rohan', 'put', path, { hours: [] })).status).toBe(403);
    expect((await as('admin.leela', 'put', path, { hours: [h('09:00', '12:00'), h('11:00', '15:00')] })).status).toBe(400);
    const week = [1, 2, 3, 4, 5].flatMap((weekday) => [h('09:00', '12:00'), h('13:00', '17:00')].map((x) => ({ ...x, weekday })));
    const res = await as('admin.leela', 'put', path, { hours: week });
    expect(res.body.data).toHaveLength(10);
    expect((await as('admin.leela', 'put', `/providers/${pun('dr.asha')}/schedule`, { hours: [] })).status).toBe(404);
  });
});

describe('appointments', () => {
  it('lets one of 10 simultaneous requests win', async () => {
    const body = { patientId: P1, providerId: ASHA, ...slot() };
    const all = await Promise.all(Array.from({ length: 10 }, () => as('reception.rohan', 'post', '/appointments', body, randomUUID())));
    expect(all.map((r) => r.status).sort()).toEqual([201, ...Array(9).fill(409)]);
    expect(all.find((r) => r.status === 409)!.body.error.code).toBe('SLOT_TAKEN');
  });

  it('repeats the first answer for the same Idempotency-Key', async () => {
    const body = { patientId: P1, providerId: ASHA, ...slot() };
    const key = randomUUID();
    const [a, b] = await Promise.all([1, 2].map(() => as('reception.rohan', 'post', '/appointments', body, key)));
    expect([a!.status, b!.status]).toEqual([201, 201]);
    expect(a!.body).toEqual(b!.body);
    const other = await as('reception.rohan', 'post', '/appointments', { ...body, ...slot() }, key);
    expect([other.status, other.body.error.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect((await as('reception.rohan', 'post', '/appointments', body)).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('refuses booking for someone else, in the past, or with a non-doctor', async () => {
    const send = (who: string, body: object) => as(who, 'post', '/appointments', { patientId: P2, providerId: ASHA, ...slot(), ...body }, randomUUID());
    expect((await send('patient1', {})).status).toBe(404);
    expect((await send('patient2', {})).status).toBe(201);
    expect((await send('reception.rohan', { startsAt: '2020-01-01T10:00:00Z', endsAt: '2020-01-01T10:30:00Z' })).status).toBe(400);
    expect((await send('reception.rohan', { providerId: blr('nurse.meera') })).body.error.code).toBe('NOT_A_DOCTOR');
    expect((await send('reception.rohan', { providerId: pun('dr.asha') })).status).toBe(422);
  });

  it('allows only sensible status changes by the right people', async () => {
    const id = await book();
    const to = (who: string, status: string) => as(who, 'post', `/appointments/${id}/status`, { status });
    expect((await to('patient1', 'checked_in')).status).toBe(403);
    expect((await to('patient2', 'cancelled')).status).toBe(404);
    expect((await to('patient1', 'cancelled')).status).toBe(200);
    expect((await to('reception.rohan', 'checked_in')).body.error.code).toBe('INVALID_TRANSITION');
  });
});

describe('availability and leave', () => {
  const free = async (date: string) => (await as('patient1', 'get', `/providers/${VIKRAM}/availability?from=${date}&days=1`)).body.data;
  const send = (body: object) => as('reception.rohan', 'post', '/appointments', { patientId: P1, providerId: VIKRAM, ...body }, randomUUID());

  it('shows free slots and removes a booked one', async () => {
    const s = slot();
    const before = await free(dateOf(s));
    expect(before.timeZone).toBe('Asia/Kolkata');
    expect(before.slots).toHaveLength(16); // 09:00 to 17:00
    expect(before.slots[0].localStart).toBe(`${dateOf(s)} 09:00`);
    await book(P1, VIKRAM, s);
    const after = await free(dateOf(s));
    expect(after.slots).toHaveLength(15);
    expect(after.slots.map((x: { localStart: string }) => x.localStart)).not.toContain(`${dateOf(s)} 10:00`);
  });

  it('refuses booking outside working hours', async () => {
    for (const s of [slot('08:30', '09:00'), slot('16:45', '17:15')]) {
      expect((await send(s)).body.error.code).toBe('OUTSIDE_WORKING_HOURS');
    }
    const sunday = new Date(Date.now() + (14 - new Date().getUTCDay()) * 86_400_000).toISOString().slice(0, 10);
    expect((await free(sunday)).slots).toEqual([]);
    expect((await send({ startsAt: `${sunday}T10:00:00+05:30`, endsAt: `${sunday}T10:30:00+05:30` })).status).toBe(422);
  });

  it('blocks leave over existing bookings, then blocks bookings during leave', async () => {
    const s = slot();
    const leave = { startsAt: `${dateOf(s)}T00:00:00+05:30`, endsAt: `${dateOf(s)}T23:59:00+05:30`, reason: 'Private' };
    const add = (who = 'admin.leela') => as(who, 'post', `/providers/${VIKRAM}/time-off`, leave);
    const id = await book(P1, VIKRAM, s);
    const refused = await add();
    expect([refused.status, refused.body.error.details[0].id]).toEqual([409, id]);
    await as('reception.rohan', 'post', `/appointments/${id}/status`, { status: 'cancelled' });
    expect((await add('dr.vikram')).status).toBe(403);
    const off = await add();
    expect(off.status).toBe(201);
    expect((await free(dateOf(s))).slots).toEqual([]);
    expect((await send(s)).body.error.code).toBe('DOCTOR_ON_LEAVE');
    expect((await as('reception.rohan', 'get', `/providers/${VIKRAM}/time-off`)).text).not.toContain('Private');
    expect((await as('admin.leela', 'delete', `/time-off/${off.body.data.id}`)).status).toBe(204);
    expect((await send(s)).status).toBe(201);
  });

  it('never lets a booking and leave for the same time both succeed', async () => {
    for (let i = 0; i < 5; i++) {
      const s = slot();
      const [b, l] = await Promise.all([send(s), as('admin.leela', 'post', `/providers/${VIKRAM}/time-off`, s)]);
      expect([b!.status, l!.status].filter((x) => x === 201), `${b!.status} ${l!.status}`).toHaveLength(1);
    }
  });

  it('follows local time when clocks change', async () => {
    const [h, u, doc] = [randomUUID(), randomUUID(), randomUUID()];
    await owner.query(`INSERT INTO hospitals (id, code, name, time_zone) VALUES ($1, 'NYC', 'Demo New York', 'America/New_York')`, [h]);
    await owner.query(`INSERT INTO users (id, hospital_id, email) VALUES ($1, $2, 'doc@nyc.example.test')`, [u, h]);
    await owner.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'doctor')`, [u]);
    await owner.query(`INSERT INTO staff (id, hospital_id, user_id, full_name) VALUES ($1, $2, $3, 'Demo')`, [doc, h, u]);
    await owner.query(`INSERT INTO provider_schedules (hospital_id, provider_id, weekday, starts_local, ends_local)
      VALUES ($1, $2, 0, '01:00', '04:00')`, [h, doc]);
    // On 14 March 2027, 02:00 to 03:00 does not exist in New York.
    const { slots } = await freeSlots(pool, h, doc, '2027-03-14', 1);
    expect(slots.map((s) => s.localStart.slice(11))).toEqual(['01:00', '01:30', '03:00', '03:30']);
    expect(slots.map((s) => s.startsAt.toISOString().slice(11, 16))).toEqual(['06:00', '06:30', '07:00', '07:30']);
  });

  it('moves an appointment, but not onto a taken slot or for another patient', async () => {
    const [a, b, c] = [slot(), slot(), slot()];
    const id = await book(P1, VIKRAM, a);
    await book(P2, VIKRAM, b);
    const move = (who: string, s: object) => as(who, 'post', `/appointments/${id}/reschedule`, s);
    expect((await move('patient1', b)).body.error.code).toBe('SLOT_TAKEN');
    expect((await move('patient2', c)).status).toBe(404);
    const moved = await move('patient1', c);
    expect(new Date(moved.body.data.startsAt)).toEqual(new Date(c.startsAt));
    expect((await send({ patientId: P2, ...a })).status).toBe(201); // the old time is free
  });

  it('opens check-in only on the day, and no-show only after the start', async () => {
    const logger = pino({ level: 'silent' });
    const strict = createApp({ logger, checks: {}, api: createApi({ observe: contract, analytics, ai: createAi({ logger }), pool, logger, limiter: memoryLimiter(), jwtSecret, cookieSecure: true }) });
    const id = await book();
    await as('reception.rohan', 'get', '/auth/me');
    for (const status of ['checked_in', 'no_show']) {
      const res = await request(strict).post(`/api/v1/appointments/${id}/status`).send({ status })
        .set('authorization', `Bearer ${tokens['reception.rohan@blr.example.test']}`);
      expect(res.body.error.code).toBe('TOO_EARLY');
    }
  });
});

describe('waiting list', () => {
  const join = async (patientId: string, date: string, providerId = ASHA) => {
    const res = await as('reception.rohan', 'post', '/waitlist', { patientId, providerId, fromDate: date, toDate: date });
    expect(res.status, res.text).toBe(201);
    return res.body.data.id as string;
  };
  const entry = async (id: string) => (await as('reception.rohan', 'get', '/waitlist?pageSize=100')).body.data.find((w: { id: string }) => w.id === id);
  const cancel = (id: string) => as('reception.rohan', 'post', `/appointments/${id}/status`, { status: 'cancelled' });

  it('offers a cancelled slot to the first person and holds it for them', async () => {
    const s = slot();
    const id = await book(P1, ASHA, s);
    const [first, second] = [await join(P2, dateOf(s)), await join(P3, dateOf(s))];
    await cancel(id);
    const offer = await entry(first);
    expect(offer).toMatchObject({ status: 'offered', startsAt: new Date(s.startsAt).toISOString() });
    expect((await entry(second)).status).toBe('waiting');
    const steal = await as('reception.rohan', 'post', '/appointments', { patientId: P1, providerId: ASHA, ...s }, randomUUID());
    expect(steal.body.error.code).toBe('SLOT_TAKEN');
    expect((await as('patient1', 'post', `/waitlist/${first}/accept`)).status).toBe(404);
    expect((await as('patient2', 'post', `/waitlist/${first}/accept`)).body.data.status).toBe('booked');
    expect((await as('patient2', 'post', `/waitlist/${first}/accept`)).body.error.code).toBe('NO_OFFER');
    expect((await as('patient2', 'get', `/appointments/${offer.appointmentId}`)).body.data.status).toBe('booked');
    expect((await as('reception.rohan', 'delete', `/waitlist/${second}`)).status).toBe(204);
  });

  it('passes a declined slot on, and does not offer it twice to the same person', async () => {
    const s = slot();
    const id = await book(P1, ASHA, s);
    const [first, second] = [await join(P2, dateOf(s)), await join(P3, dateOf(s))];
    await cancel(id);
    await as('patient2', 'post', `/waitlist/${first}/decline`);
    expect([(await entry(first)).status, (await entry(second)).status]).toEqual(['waiting', 'offered']);
    await as('patient3', 'post', `/waitlist/${second}/decline`);
    expect([(await entry(first)).status, (await entry(second)).status]).toEqual(['waiting', 'waiting']);
    expect((await as('reception.rohan', 'post', '/appointments', { patientId: P1, providerId: ASHA, ...s }, randomUUID())).status).toBe(201);
    for (const w of [first, second]) await as('reception.rohan', 'delete', `/waitlist/${w}`);
  });

  it('expires an unanswered offer once, even with several workers', async () => {
    const s = slot();
    const id = await book(P1, ASHA, s);
    const [first, second] = [await join(P2, dateOf(s)), await join(P3, dateOf(s))];
    await cancel(id);
    await owner.query(`UPDATE waitlist_entries SET offer_expires_at = now() - interval '1 minute' WHERE id = $1`, [first]);
    expect((await as('patient2', 'post', `/waitlist/${first}/accept`)).body.error.code).toBe('OFFER_EXPIRED');
    const done = await Promise.all([1, 2, 3].map(() => expireOffers(pool)));
    expect(done.reduce((a, b) => a + b)).toBe(1);
    expect([(await entry(first)).status, (await entry(second)).status]).toEqual(['waiting', 'offered']);
    expect(await lastAudit('waitlist.expire')).toMatchObject({ entity_id: first, actor_user_id: null });
    for (const w of [first, second]) await as('reception.rohan', 'delete', `/waitlist/${w}`);
    expect((await owner.query(`SELECT count(*)::int n FROM appointments WHERE status = 'held'`)).rows[0].n).toBe(0);
  });

  it('respects the dates, joins once per doctor, and hides held slots from the doctor', async () => {
    const [s, other] = [slot(), slot()];
    const id = await book(P1, VIKRAM, s);
    const w = await join(P3, dateOf(other), VIKRAM);
    const twice = await as('patient3', 'post', '/waitlist', { patientId: P3, providerId: VIKRAM, fromDate: dateOf(s), toDate: dateOf(s) });
    expect(twice.status).toBe(409);
    await cancel(id);
    expect((await entry(w)).status).toBe('waiting');
    await cancel(await book(P1, VIKRAM, other));
    expect((await entry(w)).status).toBe('offered');
    expect((await as('dr.vikram', 'get', '/appointments?status=held')).body.data).toEqual([]);
    expect((await as('dr.vikram', 'get', `/patients/${P3}`)).status).toBe(404); // an offer gives no access
  });
});

describe('visit, prescription and lab', () => {
  it('cancels a visit opened by mistake, but not one with records', async () => {
    const empty = await startVisit();
    expect((await as('dr.asha', 'post', `/encounters/${empty.id}/cancel`)).body.data.status).toBe('cancelled');
    const used = await startVisit();
    const order = await as('dr.asha', 'post', `/encounters/${used.id}/lab-orders`, { testCode: 'X', testName: 'X' });
    expect((await as('dr.asha', 'post', `/encounters/${used.id}/cancel`)).body.error.code).toBe('ENCOUNTER_HAS_RECORDS');
    expect((await as('lab.sara', 'post', `/lab-orders/${order.body.data.id}/cancel`)).status).toBe(403);
    expect((await as('dr.asha', 'post', `/lab-orders/${order.body.data.id}/cancel`)).body.data.status).toBe('cancelled');
    expect((await as('lab.sara', 'post', `/lab-orders/${order.body.data.id}/collect`)).status).toBe(409);
    expect((await as('dr.asha', 'post', `/encounters/${used.id}/cancel`)).status).toBe(200);
  });

  it('runs a complete visit', async () => {
    const { id, appointmentId } = await startVisit();
    expect((await as('dr.asha', 'patch', `/encounters/${id}`, { notes: 'Demo' })).status).toBe(200);
    expect((await as('dr.asha', 'post', `/encounters/${id}/diagnoses`, { code: 'demo-9', description: 'Demo', isPrimary: true })).status).toBe(201);
    const item = { medication: 'Demo Medicine', dose: '1 tablet', frequency: 'daily', durationDays: 3 };
    for (const items of [[], [{ ...item, durationDays: 0 }], [item, item], [{ ...item, dose: ' ' }]]) {
      expect((await as('dr.asha', 'post', `/encounters/${id}/prescriptions`, { items })).status).toBe(400);
    }
    const rx = await as('dr.asha', 'post', `/encounters/${id}/prescriptions`, { items: [item] });
    expect(rx.body.data).toMatchObject({ status: 'active', items: [item] });
    expect((await as('dr.asha', 'post', `/prescriptions/${rx.body.data.id}/cancel`)).body.data.status).toBe('cancelled');
    expect((await as('dr.asha', 'post', `/prescriptions/${rx.body.data.id}/cancel`)).status).toBe(409);

    expect((await as('dr.asha', 'post', `/encounters/${id}/complete`)).body.data.status).toBe('completed');
    expect((await as('reception.rohan', 'get', `/appointments/${appointmentId}`)).body.data.status).toBe('completed');
    expect((await as('dr.asha', 'patch', `/encounters/${id}`, { notes: 'late' })).body.error.code).toBe('ENCOUNTER_CLOSED');
  });

  it('needs check-in first, and the right doctor', async () => {
    const appointmentId = await book();
    expect((await as('dr.asha', 'post', '/encounters', { appointmentId })).body.error.code).toBe('NOT_CHECKED_IN');
    expect((await as('dr.vikram', 'post', '/encounters', { appointmentId })).status).toBe(404);
    const { id } = await startVisit();
    await book(P1, VIKRAM); // now Dr Vikram may read, but still not write
    expect((await as('dr.vikram', 'get', `/encounters/${id}`)).status).toBe(200);
    expect((await as('dr.vikram', 'patch', `/encounters/${id}`, { notes: 'x' })).body.error.code).toBe('NOT_YOUR_ENCOUNTER');
  });

  it('protects lab results from the wrong patient, wrong order and overwriting', async () => {
    const { id } = await startVisit();
    const order = async () => (await as('dr.asha', 'post', `/encounters/${id}/lab-orders`, { testCode: 'demo', testName: 'Demo test' })).body.data.id;
    const [a, b] = [await order(), await order()];
    const result = (o: string, more: object = {}) => as('lab.sara', 'post', `/lab-orders/${o}/results`, { labelMrn: 'blr-0001', valueNumeric: 5.2, unit: 'mg/dL', ...more });
    expect((await result(a)).status).toBe(409); // not collected
    for (const o of [a, b]) expect((await as('lab.sara', 'post', `/lab-orders/${o}/collect`)).status).toBe(200);
    expect((await result(a, { labelMrn: 'BLR-0002' })).body.error.code).toBe('PATIENT_MISMATCH');
    expect((await result(a, { unit: undefined })).status).toBe(400);
    const first = await result(a);
    expect(first.body.data).toMatchObject({ status: 'resulted', results: [{ valueNumeric: 5.2 }] });
    expect((await result(a)).status).toBe(409);
    expect((await result(b)).status).toBe(201);
    const correctsId = first.body.data.results[0].id;
    expect((await result(b, { correctsId })).status).toBe(422); // result of another order
    expect((await result(a, { valueNumeric: 5.4, correctsId })).body.data.results).toHaveLength(2);
    expect((await as('dr.asha', 'post', `/lab-orders/${a}/collect`)).status).toBe(403);
  });
});

describe('billing', () => {
  const lines = [{ description: 'Consultation', quantity: 2, unitPricePaise: 25_050 }];
  it('hides drafts, refuses overpayment and closes when fully paid', async () => {
    const made = await as('billing.imran', 'post', '/invoices', { patientId: P1, lines }, randomUUID());
    expect(made.body.data).toMatchObject({ totalPaise: 50_100, paidPaise: 0, status: 'draft' });
    const path = `/invoices/${made.body.data.id}`;
    expect((await as('patient1', 'get', path)).status).toBe(404);
    expect((await as('billing.imran', 'post', `${path}/issue`)).status).toBe(200);
    expect((await as('patient1', 'get', path)).status).toBe(200);
    expect((await as('patient2', 'get', path)).status).toBe(404);
    const pay = (amountPaise: number) => as('billing.imran', 'post', `${path}/payments`, { amountPaise, reference: randomUUID() }, randomUUID());
    expect((await pay(50_101)).body.error.code).toBe('OVERPAYMENT');
    const both = await Promise.all([pay(30_000), pay(30_000)]); // together too much
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await pay(20_100)).body.data).toMatchObject({ status: 'paid', paidPaise: 50_100 });
    expect((await pay(1)).status).toBe(409);
  });
  it('cannot bill one patient for the visit of another', async () => {
    const res = await as('billing.imran', 'post', '/invoices', { patientId: P2, encounterId: blr('encounter'), lines }, randomUUID());
    expect(res.body.error.code).toBe('INVALID_REFERENCE');
  });
});

describe('reports', () => {
  const period = 'from=2026-12-01&to=2026-12-01';
  const all = ['utilization', 'wait-times', 'lab-turnaround', 'population'];
  const last = () => JSON.parse(python.calls.at(-1)!.body);

  it('are for administrators only, and refusals never reach the service', async () => {
    python.calls.length = 0;
    for (const r of all) for (const who of ['patient1', 'reception.rohan', 'dr.asha', 'nurse.meera', 'lab.sara', 'billing.imran']) {
      expect((await as(who, 'get', `/reports/${r}?${period}`)).status, `${who} ${r}`).toBe(403);
    }
    expect(python.calls).toHaveLength(0);
    for (const r of all) expect((await as('admin.leela', 'get', `/reports/${r}?${period}`)).body.data, r).toEqual({ ok: true });
    expect(python.calls.every((c) => c.key === 'k'.repeat(32))).toBe(true);
  });

  it('send only the needed columns of the own hospital', async () => {
    await as('admin.leela', 'get', `/reports/population?${period}`);
    expect(last()).toEqual({ people: [{ age: 41, sex: 'female' }] });
    await as('admin.leela', 'get', `/reports/lab-turnaround?${period}`);
    expect(last().orders).toEqual([{ test: 'Demo glucose', orderedAt: '2026-12-01T04:50:00.000Z', collectedAt: '2026-12-01T05:10:00.000Z', resultedAt: '2026-12-01T07:30:00.000Z' }]);
    await as('admin.leela', 'get', `/reports/wait-times?${period}`);
    expect(last().visits).toHaveLength(1);
    await as('admin.leela', 'get', `/reports/utilization?${period}`);
    expect(last()).toMatchObject({ timeZone: 'Asia/Kolkata', firstDay: '2026-12-01' });
    expect(last().doctors.map((d: { name: string }) => d.name)).toEqual(['Dr Asha Demo', 'Dr Vikram Demo']);
    for (const c of python.calls) expect(c.body).not.toMatch(/Test Patient|BLR-0|example\.test/);
  });

  it('refuse a period that is reversed or too long', async () => {
    for (const q of ['from=2026-12-02&to=2026-12-01', 'from=2026-01-01&to=2026-12-01', 'from=x&to=y']) {
      expect((await as('admin.leela', 'get', `/reports/population?${q}`)).status).toBe(400);
    }
  });

  it('fail safely when the service is slow, broken or busy, while the rest works', async () => {
    const ask = () => as('admin.leela', 'get', `/reports/population?${period}`);
    python.answer = () => [500, { error: { message: 'secret detail' } }];
    const broken = await ask();
    expect([broken.status, broken.body.error.code]).toEqual([503, 'REPORTS_UNAVAILABLE']);
    expect(broken.text).not.toContain('secret');
    python.answer = () => [200, { ok: true }];
    python.delay = 600;
    expect((await ask()).body.error.code).toBe('REPORTS_UNAVAILABLE');
    python.delay = 100;
    const codes = (await Promise.all(Array.from({ length: 12 }, ask))).map((r) => r.body.error?.code ?? 'ok');
    expect(codes.filter((c) => c === 'ok').length).toBeGreaterThanOrEqual(4); // one full Reports page
    expect(codes).toContain('REPORTS_BUSY');
    python.delay = 0;
    expect((await as('reception.rohan', 'get', '/patients')).status).toBe(200);
    expect((await ask()).status).toBe(200);
    await expect(createAnalytics({ logger: pino({ level: 'silent' }) }).post('/x', {}, 'r')).rejects.toMatchObject({ code: 'REPORTS_OFF' });
  });

  it('check a CSV file and explain a file problem', async () => {
    await as('lab.sara', 'get', '/auth/me');
    const send = (body: string, who = 'lab.sara') => request(app).post('/api/v1/reports/file-check/labs').set('content-type', 'text/csv')
      .set('authorization', `Bearer ${tokens[`${who}@blr.example.test`]}`).send(body);
    python.answer = () => [200, { dataQuality: { received: 1, used: 1 } }];
    expect((await send('a,b\n1,2\n')).status).toBe(200);
    expect(python.calls.at(-1)).toMatchObject({ path: '/v1/files/labs/check', body: 'a,b\n1,2\n' });
    python.answer = () => [422, { error: { message: 'Missing columns: unit' } }];
    expect((await send('a\n')).body.error).toMatchObject({ code: 'FILE_PROBLEM', message: 'Missing columns: unit' });
    python.answer = () => [200, { ok: true }];
    expect((await send('a', 'dr.asha')).status).toBe(403);
    expect((await as('lab.sara', 'post', '/reports/file-check/labs', {})).status).toBe(400);
    expect((await send('x'.repeat(2_200_000))).status).toBe(413);
  });

  it('record the moment of check-in', async () => {
    const { appointmentId } = await startVisit();
    const row = (await owner.query('SELECT checked_in_at FROM appointments WHERE id = $1', [appointmentId])).rows[0];
    expect(Date.now() - row.checked_in_at.getTime()).toBeLessThan(10_000);
  });
});

describe('audit', () => {
  it('undoes the change when the audit entry cannot be written', async () => {
    await owner.query('REVOKE INSERT ON audit_logs FROM medicore_app');
    try {
      const res = await as('reception.rohan', 'patch', `/patients/${P2}`, { fullName: 'Should Not Save' });
      expect(res.status).toBe(500);
      expect(res.text).not.toMatch(/audit_logs|permission/);
    } finally { await owner.query('GRANT INSERT ON audit_logs TO medicore_app'); }
    expect((await as('reception.rohan', 'get', `/patients/${P2}`)).body.data.fullName).not.toBe('Should Not Save');
  });
  it('lets the administrator review refused access', async () => {
    await as('patient2', 'get', `/patients/${P1}`);
    const res = await as('admin.leela', 'get', `/audit-logs?outcome=denied&patientId=${P1}&pageSize=1`);
    expect(res.body.data[0]).toMatchObject({ actor: 'patient2@blr.example.test', action: 'patient.read', reason: 'no_relationship' });
    expect(res.body.page).toEqual({ page: 1, pageSize: 1, hasMore: true });
  });
});
