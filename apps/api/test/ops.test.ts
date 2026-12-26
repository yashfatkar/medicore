import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAi } from '../src/ai/client.js';
import { createAnalytics } from '../src/analytics.js';
import { createApi } from '../src/api.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { seedId } from '../src/db/seed.js';
import { isDatabaseDown } from '../src/errors.js';
import { checkIntegrity } from '../src/ops/integrity.js';
import { createStats } from '../src/ops/stats.js';
import { createWatch, findProblems, sendTo } from '../src/ops/watch.js';
import { memoryLimiter } from '../src/rate-limit.js';
import { withSecretFiles } from '../src/secrets.js';
import { contract } from './contract.js';
import { appUrl, DEMO_PASSWORD, ownerUrl, rebuildDatabase } from './setup.js';

const logger = pino({ level: 'silent' }), BLR = seedId('BLR:hospital'), PUN = seedId('PUN:hospital'), VIKRAM = seedId('BLR:user:dr.vikram');
let pool: pg.Pool, owner: pg.Pool;
const build = (p: pg.Pool, onRequest?: any) => createApp({ logger, checks: {}, onRequest, api: createApi({ observe: contract, pool: p, logger, ai: createAi({ logger }), analytics: createAnalytics({ logger }), limiter: memoryLimiter(), jwtSecret: 's'.repeat(40), cookieSecure: true }) });
beforeAll(async () => { await rebuildDatabase(); pool = new pg.Pool({ connectionString: appUrl, max: 5 }); owner = new pg.Pool({ connectionString: ownerUrl }); });
afterAll(async () => { await pool?.end(); await owner?.end(); });
beforeEach(async () => { await owner.query('DELETE FROM alerts; DELETE FROM request_stats; DELETE FROM backups; DELETE FROM agent_steps; DELETE FROM agent_runs; DELETE FROM ai_feedback; DELETE FROM ai_runs; DELETE FROM ai_settings'); });
const token = async (app: any, email: string) => (await request(app).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD })).body.data.accessToken as string;
const alerts = async () => (await owner.query('SELECT rule, hospital_id, value::float, action, resolved_at IS NULL AS open FROM alerts ORDER BY opened_at')).rows;
const runaway = (n: number) => owner.query(`INSERT INTO agent_runs (hospital_id, user_id, patient_id, source, status, reason, toolset, finished_at) SELECT $1, $2, $3, 'web', 'escalated', 'too_many_steps', 't', now() FROM generate_series(1, $4)`, [BLR, seedId('BLR:user:patient1'), seedId('BLR:patient1'), n]);

describe('alerts', () => {
  it('finds nothing on a healthy system', async () => { expect(await findProblems(pool, undefined, true)).toEqual([]); });
  it('sees one person who tries to open many records, keeps one alert, and closes it later', async () => {
    const deny = (n: number) => owner.query(`INSERT INTO audit_logs (hospital_id, actor_user_id, action, entity_type, outcome, reason) SELECT $1, $2, 'patient.read', 'patient', 'denied', 'no_relationship' FROM generate_series(1, $3)`, [BLR, VIKRAM, n]);
    const watch = createWatch(pool, logger);
    await deny(19);
    expect(await watch()).toBe(0);
    await deny(1);
    expect(await watch()).toBe(1);
    await deny(5);
    expect(await watch()).toBe(0);
    expect(await alerts()).toMatchObject([{ rule: 'denied_access', hospital_id: BLR, value: 25, open: true }]);
    await createWatch(pool, logger, { limits: { ...(await import('../src/ops/watch.js')).LIMITS, denied: 100 } })();
    expect(await alerts()).toMatchObject([{ rule: 'denied_access', open: false }]);
  });
  it('switches the helper of one hospital off when it runs in circles, once, and writes it down', async () => {
    await runaway(3);
    const sent: any[] = [], watch = createWatch(pool, logger, { send: async (a) => { sent.push(a); } });
    await watch();
    const settings = async () => (await owner.query('SELECT hospital_id, enabled, agent_enabled FROM ai_settings')).rows;
    expect(await settings()).toEqual([{ hospital_id: BLR, enabled: true, agent_enabled: false }]);
    // The denied attempts of the test before are still in the audit log: nobody can delete them.
    expect(sent.filter((a) => a.rule !== 'denied_access')).toEqual([{ rule: 'agent_runaway', level: 'critical', value: 3, threshold: 3, action: 'helper_switched_off' }]);
    expect((await owner.query(`SELECT metadata FROM audit_logs WHERE reason = 'automatic'`)).rows).toHaveLength(1);
    await watch();
    expect(await alerts()).toContainEqual(expect.objectContaining({ rule: 'agent_runaway', open: true })); // stays open while it is off
    await owner.query('UPDATE ai_settings SET agent_enabled = true, updated_at = now()'); // a person switched it on
    await watch();
    expect((await settings())[0].agent_enabled).toBe(true);
    expect(await alerts()).toContainEqual(expect.objectContaining({ rule: 'agent_runaway', open: false }));
    await runaway(3); // but the cause was not repaired
    await watch();
    expect((await settings())[0].agent_enabled).toBe(false);
  });
  it('sees late messages, errors, cost, fallback, failing tools and missing backups', async () => {
    const day = 26 * 3_600_000 + 3_600_000;
    await owner.query(`INSERT INTO messages (hospital_id, patient_id, appointment_id, kind, channel, starts_at, created_at) VALUES ($1, $2, $3, 'booked', 'email', now(), now() - interval '11 minutes')`, [BLR, seedId('BLR:patient1'), seedId('BLR:appt')]);
    await owner.query(`INSERT INTO request_stats VALUES (date_trunc('minute', now()), 'patients', 100, 10, 1000, 90)`);
    await owner.query(`INSERT INTO ai_runs (hospital_id, user_id, kind, outcome, ms, tokens_in) SELECT $1, $2, 'answer', 'sources_only', 70000, 20000 FROM generate_series(1, 10)`, [PUN, seedId('PUN:user:patient1')]);
    await owner.query(`INSERT INTO backups (kind, ok, seconds, finished_at) VALUES ('backup', true, 1, $1), ('backup', false, 1, now())`, [new Date(Date.now() - day)]);
    const found = (await findProblems(pool)).filter((f) => f.rule !== 'denied_access');
    expect(found.map((f) => [f.rule, f.hospitalId, f.value])).toEqual([['api_errors', null, 10], ['messages_late', BLR, 11], ['ai_fallback', PUN, 100], ['ai_slow', PUN, 70000], ['ai_cost', PUN, 100], ['backup_old', null, 27]]);
    await owner.query('DELETE FROM messages');
  });
  it('sends no person and no patient to the outside', async () => {
    let body = '';
    const server = createServer((req, res) => { req.on('data', (d) => { body += d; }); req.on('end', () => res.end()); });
    await new Promise<void>((r) => { server.listen(0, r); });
    await sendTo(`http://localhost:${(server.address() as AddressInfo).port}`)({ rule: 'denied_access', level: 'critical', value: 25, threshold: 20, action: null });
    server.close();
    expect(JSON.parse(body)).toEqual({ text: 'MediCore critical: denied_access is 25 (limit 20)' });
  });
});

describe('status page', () => {
  it('shows an administrator the own hospital and the whole system only', async () => {
    await owner.query(`INSERT INTO alerts (rule, hospital_id, level, value, threshold) VALUES ('ai_cost', $1, 'warning', 90, 80), ('ai_cost', $2, 'warning', 95, 80), ('api_errors', NULL, 'critical', 10, 5)`, [BLR, PUN]);
    const app = build(pool), r = await request(app).get('/api/v1/ops/status').set('authorization', `Bearer ${await token(app, 'admin.leela@blr.example.test')}`);
    expect(r.status, r.text).toBe(200);
    expect(r.body.data.alerts.map((a: any) => [a.rule, a.value, a.wholeSystem])).toEqual(expect.arrayContaining([['ai_cost', 90, false], ['api_errors', 10, true]]));
    expect(r.body.data.alerts).toHaveLength(2);
  });
  it('counts requests by area, without addresses, and keeps them while the database is away', async () => {
    const away = new pg.Pool({ connectionString: 'postgres://x:x@localhost:1/x' }), broken = createStats(away, logger);
    broken.record('/api/v1/patients/123', 503, 12);
    await broken.flush();
    const s = createStats(pool, logger);
    for (const [p, code, ms] of [['/api/v1/patients/secret-id', 200, 10], ['/api/v1/patients', 500, 30], ['/api/v1/what-is-this', 404, 1], ['/health', 200, 1]] as const) s.record(p, code, ms);
    await s.flush(); await s.flush();
    expect((await owner.query('SELECT area, requests, errors, slowest_ms FROM request_stats ORDER BY area')).rows).toEqual([{ area: 'other', requests: 1, errors: 0, slowest_ms: 1 }, { area: 'patients', requests: 2, errors: 1, slowest_ms: 30 }]);
    await away.end();
  });
});

describe('many people at the same moment', () => {
  it('gives everybody a clear answer quickly, for the same doctor and for the same patient', async () => {
    // As many connections as the real API. With fewer, the problem does not show.
    const wide = new pg.Pool({ connectionString: appUrl, max: 20 }), app = build(wide), t = await token(app, 'reception.rohan@blr.example.test');
    const d = new Date(Date.now() + 35 * 86_400_000); d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7));
    const day = d.toISOString().slice(0, 10);
    // The database counts how often transactions blocked each other, also when a retry has hidden it.
    const blocked = async () => (await owner.query('SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()')).rows[0].n;
    const before = await blocked();
    for (const [n0, hour] of ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00'].entries()) {
      const doctors = n0 < 4 ? 1 : 2; // first one doctor for all, then two, so that a patient is wanted twice
      const startsAt = new Date(`${day}T${hour}:00+05:30`).toISOString(), endsAt = new Date(Date.parse(startsAt) + 1_800_000).toISOString(), t0 = Date.now();
      const all = await Promise.all(Array.from({ length: 40 }, (_, n) => request(app).post('/api/v1/appointments').set({ authorization: `Bearer ${t}`, 'idempotency-key': crypto.randomUUID() })
        .send({ patientId: seedId(`BLR:patient${(n % 3) + 1}`), providerId: seedId(n % doctors ? 'BLR:dr.asha' : 'BLR:dr.vikram'), startsAt, endsAt })));
      const codes = all.map((r) => (r.status === 201 ? 'booked' : r.body.error.code));
      expect(codes.filter((c) => c === 'booked'), codes.join()).toHaveLength(doctors);
      expect(codes.every((c) => ['booked', 'SLOT_TAKEN', 'PATIENT_BUSY'].includes(c)), codes.join()).toBe(true);
      expect(Date.now() - t0).toBeLessThan(5000);
    }
    await wide.end();
    await new Promise((r) => { setTimeout(r, 1500); }); // the counter is a little late
    expect(await blocked()).toBe(before);
  });
});

describe('a database that is away', () => {
  it('gives a safe answer that says that nothing was saved', async () => {
    const away = new pg.Pool({ connectionString: 'postgres://user:hidden-password@localhost:1/x', connectionTimeoutMillis: 500 }), app = build(away);
    const t = await token(build(pool), 'patient1@blr.example.test');
    for (const r of [await request(app).post('/api/v1/auth/login').send({ email: 'patient1@blr.example.test', password: DEMO_PASSWORD }), await request(app).get('/api/v1/auth/me').set('authorization', `Bearer ${t}`)]) {
      expect([r.status, r.body.error.code]).toEqual([503, 'TEMPORARILY_UNAVAILABLE']);
      expect(r.text).not.toMatch(/ECONN|localhost|hidden|stack/);
    }
    await away.end();
  });
  it('survives a connection that is cut in the middle of the work, and books nothing twice afterwards', async () => {
    const app = build(pool), t = await token(app, 'patient2@blr.example.test'), key = crypto.randomUUID();
    const d = new Date(Date.now() + 21 * 86_400_000); d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7));
    const startsAt = new Date(`${d.toISOString().slice(0, 10)}T10:00:00+05:30`).toISOString();
    const send = () => request(app).post('/api/v1/appointments').set({ authorization: `Bearer ${t}`, 'idempotency-key': key }).send({ patientId: seedId('BLR:patient2'), providerId: seedId('BLR:dr.asha'), startsAt, endsAt: new Date(Date.parse(startsAt) + 1_800_000).toISOString() });
    const lock = await owner.connect();
    await lock.query('BEGIN; LOCK TABLE appointments IN ACCESS EXCLUSIVE MODE');
    const waiting = send().then((r) => r);
    await new Promise((r) => { setTimeout(r, 400); });
    await owner.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'medicore_app' AND datname = current_database()`);
    expect((await waiting).body.error.code).toBe('TEMPORARILY_UNAVAILABLE');
    await lock.query('ROLLBACK'); lock.release();
    const again = await send(), third = await send();
    expect([again.status, third.status]).toEqual([201, 201]);
    expect(third.body.data.id).toBe(again.body.data.id);
    expect((await owner.query('SELECT count(*)::int AS n FROM appointments WHERE starts_at = $1', [startsAt])).rows[0].n).toBe(1);
    expect((await checkIntegrity(pool)).every((c) => c.problems === 0)).toBe(true);
  });
  it('tells an outage apart from a mistake', () => {
    expect([{ code: 'ECONNREFUSED' }, { code: '57P01' }, { code: '55000' }, { code: '08006' }, { message: 'timeout exceeded when trying to connect' }].every(isDatabaseDown)).toBe(true);
    expect([{ code: '23505' }, { code: '57014' }, new Error('x'), null].some(isDatabaseDown)).toBe(false);
  });
});

describe('secrets and rights', () => {
  it('reads secrets from files and never prints them', async () => {
    const dir = await mkdtemp(`${tmpdir()}/s-`);
    await writeFile(`${dir}/jwt`, `${'j'.repeat(40)}\n`); await writeFile(`${dir}/empty`, '\n');
    const base = { DATABASE_URL: 'postgres://a@b/c', REDIS_URL: 'redis://r' };
    expect(loadConfig({ ...base, JWT_SECRET_FILE: `${dir}/jwt` }).JWT_SECRET).toBe('j'.repeat(40));
    expect(() => withSecretFiles({ JWT_SECRET_FILE: `${dir}/missing` })).toThrow('JWT_SECRET_FILE: the file cannot be read');
    expect(() => withSecretFiles({ JWT_SECRET_FILE: `${dir}/empty` })).toThrow('is empty');
    expect(withSecretFiles({ PIP_CONFIG_FILE: '/not/there' })).toEqual({ PIP_CONFIG_FILE: '/not/there' });
    expect(() => withSecretFiles({ JWT_SECRET: 'x', JWT_SECRET_FILE: `${dir}/jwt` })).toThrow('not both');
  });
  it('lets the backup login read everything and change nothing', async () => {
    await owner.query(`ALTER ROLE medicore_backup LOGIN PASSWORD 'only-in-tests'`);
    const u = new URL(ownerUrl); u.username = 'medicore_backup'; u.password = 'only-in-tests';
    const backup = new pg.Pool({ connectionString: u.href, max: 1 });
    try {
      expect((await backup.query('SELECT count(*)::int AS n FROM patients')).rows[0].n).toBeGreaterThan(0);
      for (const sql of [`UPDATE patients SET full_name = 'x'`, 'DELETE FROM appointments', 'DROP TABLE alerts', 'DELETE FROM backups', `INSERT INTO audit_logs (action) VALUES ('x')`]) await expect(backup.query(sql), sql).rejects.toThrow(/permission denied|must be owner/);
      await backup.query(`INSERT INTO backups (kind, ok, seconds) VALUES ('backup', true, 1)`);
    } finally { await backup.end(); await owner.query('ALTER ROLE medicore_backup NOLOGIN PASSWORD NULL'); }
  });
});
