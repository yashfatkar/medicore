// Privacy tests that are made from the list of addresses. A new address is tested without writing a new test.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/access.js';
import { createAi } from '../src/ai/client.js';
import { createAnalytics } from '../src/analytics.js';
import { createApi } from '../src/api.js';
import { createApp } from '../src/app.js';
import { seedKnowledge } from '../src/db/seed-knowledge.js';
import { seedId } from '../src/db/seed.js';
import { CONTRACT } from '../src/docs/contract.js';
import { docOf, errorsOf } from '../src/docs/openapi.js';
import { toPostman } from '../src/docs/postman.js';
import { ERRORS } from '../src/errors.js';
import type { Endpoint } from '../src/http.js';
import { memoryLimiter } from '../src/rate-limit.js';
import { contract } from './contract.js';
import { appUrl, DEMO_PASSWORD, ownerUrl, rebuildDatabase } from './setup.js';

const PEOPLE: Record<Role, string> = { patient: 'patient1', receptionist: 'reception.rohan', doctor: 'dr.asha', nurse: 'nurse.meera', lab_technician: 'lab.sara', billing_officer: 'billing.imran', administrator: 'admin.leela' };
const ROLES = Object.keys(PEOPLE) as Role[];
const logger = pino({ level: 'silent' });
let pool: pg.Pool, owner: pg.Pool, app: ReturnType<typeof createApp>, api: ReturnType<typeof createApi>;
const tokens: Record<string, string> = {};
/** Real ids of patient 1 in Bangalore, for every kind of address. */
const IDS: [string, string][] = [['/patients/', 'patient1'], ['/providers/', 'dr.asha'], ['/staff/', 'dr.vikram'], ['/appointments/', 'appt'], ['/encounters/', 'encounter'], ['/prescriptions/', 'rx'], ['/lab-orders/', 'lab'], ['/invoices/', 'inv']];
const other: Record<string, string> = {};
const idFor = (path: string) => { const k = IDS.find(([p]) => path.startsWith(p)); return k ? seedId(`BLR:${k[1]}`) : Object.entries(other).find(([p]) => path.startsWith(p))?.[1] ?? randomUUID(); };

async function send(who: string | null, e: Endpoint, id = idFor(e.path)) {
  const path = e.path.replace(':id', id).replace(':scope', 'data_sharing').replace(':kind', 'labs');
  const query = e.path.startsWith('/reports/') ? { from: '2026-12-01', to: '2026-12-10' } : e.path.endsWith('/availability') ? { from: '2030-01-07' } : {};
  const r = request(app)[e.method](`/api/v1${path}`).query(query).set('idempotency-key', randomUUID());
  if (who) r.set('authorization', `Bearer ${tokens[who] ??= (await request(app).post('/api/v1/auth/login').send({ email: who.includes('@') ? who : `${who}@blr.example.test`, password: DEMO_PASSWORD })).body.data.accessToken}`);
  if (path.includes('file-check')) return r.type('text/csv').send('id\n1\n');
  return e.method === 'get' || e.method === 'delete' ? r : r.send((docOf(e)?.example ?? {}) as object);
}

beforeAll(async () => {
  await rebuildDatabase();
  await seedKnowledge(ownerUrl);
  pool = new pg.Pool({ connectionString: appUrl, max: 10 });
  owner = new pg.Pool({ connectionString: ownerUrl });
  api = createApi({ observe: contract, pool, logger, ai: createAi({ logger }), aiPerTenMinutes: 10_000, analytics: createAnalytics({ logger }), limiter: memoryLimiter(), jwtSecret: 's'.repeat(40), cookieSecure: true });
  app = createApp({ logger, checks: {}, api });
  const add = async (path: string, sql: string, values: unknown[]) => { other[path] = (await owner.query(sql, values)).rows[0].id; };
  const h = seedId('BLR:hospital'), p = seedId('BLR:patient1'), d = seedId('BLR:dr.asha');
  await add('/waitlist/', `INSERT INTO waitlist_entries (hospital_id, patient_id, provider_id, from_date, to_date) VALUES ($1, $2, $3, '2030-01-07', '2030-01-08') RETURNING id`, [h, p, d]);
  await add('/time-off/', `INSERT INTO provider_time_off (hospital_id, provider_id, starts_at, ends_at) VALUES ($1, $2, '2030-02-01', '2030-02-02') RETURNING id`, [h, d]);
  await add('/documents/', `SELECT id FROM knowledge_documents WHERE hospital_id = $1 LIMIT 1`, [h]);
  await add('/agent/runs/', `INSERT INTO agent_runs (hospital_id, user_id, patient_id, source, toolset) VALUES ($1, $2, $3, 'web', 'test') RETURNING id`, [h, seedId('BLR:user:patient1'), p]);
  await add('/assistant/runs/', `INSERT INTO ai_runs (hospital_id, user_id, kind, outcome, ms) VALUES ($1, $2, 'answer', 'answered', 1) RETURNING id`, [h, seedId('BLR:user:patient1')]);
  await add('/messages/', `INSERT INTO messages (hospital_id, patient_id, appointment_id, kind, channel, status, finished_at, starts_at) SELECT $1, $2, $3, 'booked', 'email', 'failed', now(), '2026-12-01T10:00:00Z' RETURNING id`, [h, p, seedId('BLR:appt')]);
});
afterAll(async () => { await pool?.end(); await owner?.end(); });
/** Everything that a refused request must not change. The audit log is left out: it must grow. */
const snapshot = async () => (await owner.query(`SELECT (SELECT json_agg(t ORDER BY id) FROM appointments t)::text || (SELECT json_agg(t ORDER BY id) FROM encounters t)::text || (SELECT json_agg(t ORDER BY id) FROM invoices t)::text
  || (SELECT json_agg(t ORDER BY id) FROM consents t)::text || (SELECT json_agg(t ORDER BY id) FROM prescriptions t)::text || (SELECT json_agg(t ORDER BY id) FROM lab_orders t)::text || (SELECT json_agg(t ORDER BY id) FROM patients t)::text
  || (SELECT json_agg(t ORDER BY id) FROM waitlist_entries t)::text || (SELECT json_agg(t ORDER BY id) FROM knowledge_documents t)::text || (SELECT json_agg(t ORDER BY id) FROM messages t)::text || (SELECT json_agg(t ORDER BY id) FROM provider_time_off t)::text AS x`)).rows[0].x;

describe('every address', () => {
  it('needs a login', async () => {
    for (const e of api.endpoints) expect((await send(null, e)).status, `${e.method} ${e.path}`).toBe(401);
  });
  it('refuses every role that is not on its list, changes nothing, and writes it to the audit log', async () => {
    const before = await snapshot();
    let tries = 0;
    for (const e of api.endpoints) {
      const allowed = e.spec.roles;
      if (allowed === 'any') continue;
      for (const role of ROLES.filter((r) => !allowed.includes(r))) {
        const r = await send(PEOPLE[role], e);
        expect([r.status, r.body.error?.code], `${role}: ${e.method} ${e.path}`).toEqual([403, 'FORBIDDEN']);
        tries++;
      }
    }
    expect(tries).toBeGreaterThan(300);
    expect(await snapshot()).toBe(before);
    expect((await owner.query(`SELECT count(*)::int AS n FROM audit_logs WHERE outcome = 'denied' AND reason = 'role_not_allowed'`)).rows[0].n).toBe(tries);
  });
  it('hides the records of another hospital, also from people with the right role', async () => {
    const before = await snapshot();
    for (const e of api.endpoints.filter((x) => x.path.includes(':id'))) {
      for (const role of e.spec.roles === 'any' ? ROLES : e.spec.roles) {
        const r = await send(`${PEOPLE[role]}@pun.example.test`, e);
        const where = `${role} of Pune: ${e.method} ${e.path} ${r.text}`;
        // Working hours have no patient data, so an empty list is enough. Exchange is switched off here.
        if (r.status === 200) expect(r.body, where).toEqual({ data: [], ...(r.body.page && { page: { page: 1, pageSize: 20, hasMore: false } }) });
        else expect([404, 503], where).toContain(r.status);
      }
    }
    expect(await snapshot()).toBe(before);
  });
  it('hides the records of one patient from another patient', async () => {
    const before = await snapshot();
    let tries = 0;
    for (const e of api.endpoints.filter((x) => x.path.includes(':id') && x.spec.roles !== 'any' && x.spec.roles.includes('patient'))) {
      const r = await send('patient2', e);
      expect(r.status, `${e.method} ${e.path} ${r.text}`).toBe(404);
      tries++;
    }
    expect(tries).toBeGreaterThan(15);
    expect(await snapshot()).toBe(before);
    for (const path of ['/appointments', '/waitlist']) {
      const r = await request(app).get(`/api/v1${path}`).query({ patientId: seedId('BLR:patient1') }).set('authorization', `Bearer ${tokens.patient2}`);
      expect(r.body.data, path).toEqual([]);
    }
  });
  it('answers the lists for the right roles as documented', async () => {
    const wanted: [string, Role][] = [['/departments', 'patient'], ['/providers', 'patient'], ['/providers/:id/schedule', 'patient'], ['/staff', 'administrator'], ['/documents', 'administrator'], ['/lab-orders', 'lab_technician'], ['/audit-logs', 'administrator'], ['/agent/runs/:id', 'patient']];
    for (const [path, role] of wanted) {
      const r = await send(PEOPLE[role], api.endpoints.find((e) => e.method === 'get' && e.path === path)!);
      expect(r.status, `${path} ${r.text}`).toBe(200);
      if (path !== '/lab-orders' && path !== '/agent/runs/:id') expect(r.body.data.length, path).toBeGreaterThan(0);
    }
    const dept = api.endpoints.find((e) => e.path === '/departments' && e.method === 'post')!;
    expect((await send(PEOPLE.administrator, dept)).status).toBe(201);
    expect((await send(PEOPLE.administrator, dept)).body.error.code).toBe('ALREADY_EXISTS');
    expect((await send(PEOPLE.doctor, api.endpoints.find((e) => e.path === '/prescriptions/:id/complete')!)).body.data.status).toBe('completed');
  });
});

describe('the documentation', () => {
  it('describes exactly the addresses that exist, and every error code is used', () => {
    expect(Object.keys(CONTRACT).sort()).toEqual(api.endpoints.map((e) => `${e.method} ${e.path}`).sort());
    const listed = new Set(api.endpoints.flatMap(errorsOf));
    const general = ['BAD_REQUEST', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR', 'INVALID_CREDENTIALS', 'TOO_MANY_ATTEMPTS', 'BAD_SIGNATURE'];
    expect(Object.keys(ERRORS).filter((c) => !listed.has(c as never) && !general.includes(c))).toEqual([]);
  });
  it('has examples that the API accepts, and complete schemas', () => {
    for (const e of api.endpoints) {
      const example = docOf(e)!.example;
      if (e.spec.body && !e.path.includes('file-check')) {
        expect(example, `${e.path} has no example`).toBeDefined();
        const r = e.spec.body.safeParse(example);
        expect(r.success, `${e.path}: ${r.error}`).toBe(true);
      }
    }
    const doc = api.document() as any;
    const ajv = addFormats.default(new Ajv2020.default({ strict: false }));
    ajv.addSchema({ $id: 'doc', components: doc.components });
    for (const name of Object.keys(doc.components.schemas)) expect(() => ajv.getSchema(`doc#/components/schemas/${name}`), name).not.toThrow();
    expect(JSON.stringify(doc)).not.toContain('"$ref":"#/components/schemas/body');
  });
  it('is the same as the files in docs/generated', async () => {
    const file = await readFile(new URL('../../../docs/generated/openapi.json', import.meta.url), 'utf8').catch(() => null);
    if (file === null) return; // the image for tests has no docs folder; the pipeline checks it with "npm run docs:check"
    const now = JSON.parse(JSON.stringify(api.document()));
    expect(JSON.parse(file), 'run: npm run docs').toEqual(now);
    const collection = toPostman(now), requests = collection.item.flatMap((f) => f.item);
    expect(requests).toHaveLength(api.endpoints.length + 4);
    expect(requests[0]!.name).toBe('Log in');
    expect(JSON.stringify(collection)).not.toContain(DEMO_PASSWORD);
  });
  it('is shown in the browser without a login, and can be switched off', async () => {
    expect((await request(app).get('/api/v1/docs')).text).toContain('swagger-ui-bundle.js');
    for (const f of ['docs/start.js', 'docs/files/swagger-ui.css', 'openapi.json']) expect((await request(app).get(`/api/v1/${f}`)).status, f).toBe(200);
    expect((await request(app).get('/api/v1/docs/files/..%2f..%2fpackage.json')).status).toBeGreaterThanOrEqual(400);
    const off = createApp({ logger, checks: {}, api: createApi({ docs: false, pool, logger, ai: createAi({ logger }), analytics: createAnalytics({ logger }), limiter: memoryLimiter(), jwtSecret: 's'.repeat(40), cookieSecure: true }) });
    expect((await request(off).get('/api/v1/docs')).status).toBe(404);
  });
});
