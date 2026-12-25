import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expireRuns, LIMITS } from '../src/agent/run.js';
import { TOOLS } from '../src/agent/tools.js';
import { AiProblem, type AiClient } from '../src/ai/client.js';
import { createAnalytics } from '../src/analytics.js';
import { createApi } from '../src/api.js';
import { createApp } from '../src/app.js';
import { seedId } from '../src/db/seed.js';
import { memoryLimiter } from '../src/rate-limit.js';
import { contract } from './contract.js';
import { appUrl, DEMO_PASSWORD, ownerUrl, rebuildDatabase } from './setup.js';

const P1 = seedId('BLR:patient1'), P2 = seedId('BLR:patient2'), ASHA = seedId('BLR:dr.asha'), VIKRAM = seedId('BLR:dr.vikram');
const logger = pino({ level: 'silent' });
let pool: pg.Pool, owner: pg.Pool, app: ReturnType<typeof createApp>, server: Server;
const tokens: Record<string, string> = {};

/** Stands in for the Python service: plays the steps that a test wants. */
type Next = { tool: string; args?: object } | { stop: string } | { refused: string } | 'down' | ((body: any) => Next | Promise<Next>);
const model = { steps: [] as Next[], seen: [] as any[] };
const ai: AiClient = {
  async call(path, body: any, shape) {
    if (path === '/v1/info') return shape.parse({ ready: true, provider: 'mock', chatModel: 'fake', embedModel: 'fake', prompts: [{ task: 'agent', version: 'v1', approved: true }] });
    model.seen.push(body);
    let next = model.steps.shift() ?? { stop: 'not_possible' };
    if (typeof next === 'function') next = await next(body);
    if (next === 'down') throw new AiProblem('unavailable');
    const run = { model: 'fake', prompt: 'agent/v1', tokensIn: 100, tokensOut: 10, ms: 5 }, empty = { tool: null, args: {}, reason: null, run };
    return shape.parse('refused' in next ? { ...empty, outcome: 'refused', reason: next.refused, run: null } : 'stop' in next ? { ...empty, outcome: 'stop', reason: next.stop } : { ...empty, outcome: 'call', tool: (next as any).tool, args: (next as any).args ?? {} });
  },
};
async function login(who: string) {
  const email = who.includes('@') ? who : `${who}@blr.example.test`;
  return tokens[who] ??= (await request(app).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD })).body.data.accessToken;
}
async function as(who: string, method: 'get' | 'post' | 'patch', path: string, body?: object) {
  const r = request(app)[method](`/api/v1${path}`).set('authorization', `Bearer ${await login(who)}`);
  return body ? r.send(body) : r;
}
const lines = (r: request.Response) => r.text.trim().split('\n').map((l) => JSON.parse(l));
async function start(who: string, steps: Next[], body: object = {}) {
  model.steps = [...steps];
  const r = await as(who, 'post', '/agent/runs', { request: 'Please help me', ...body });
  expect(r.status, r.text).toBe(200);
  return lines(r).at(-1).run;
}
async function go(who: string, id: string, steps: Next[], text?: string) {
  model.steps = [...steps];
  const r = await as(who, 'post', `/agent/runs/${id}/continue`, text ? { text } : {});
  return r.status === 200 ? lines(r).at(-1).run : r;
}
const approve = (who: string, run: any, revision = run.revision) => as(who, 'post', `/agent/runs/${run.id}/approve`, { revision });
const appointments = async (patient = P1) => (await owner.query(`SELECT id, status, starts_at, provider_id FROM appointments WHERE patient_id = $1 AND starts_at > now() ORDER BY starts_at`, [patient])).rows;
const row = async (id: string) => (await owner.query('SELECT * FROM agent_runs WHERE id = $1', [id])).rows[0];
// A Monday two to three weeks ahead, so every test finds free times.
const monday = (() => { const d = new Date(Date.now() + 14 * 86_400_000); d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7)); return d.toISOString().slice(0, 10); })();
const at = (hour: string, day = monday) => new Date(`${day}T${hour}:00+05:30`).toISOString();
const find = { tool: 'find_free_times', args: { doctor: 'D1', from: monday, days: 1 } };
const BOOK: Next[] = [{ tool: 'list_doctors' }, find, { tool: 'book_appointment', args: { time: 'T1' } }];
const book = async (who: string, patientId: string, hour: string, providerId = ASHA) => {
  const startsAt = at(hour), r = await request(app).post('/api/v1/appointments').set({ authorization: `Bearer ${await login(who)}`, 'idempotency-key': crypto.randomUUID() })
    .send({ patientId, providerId, startsAt, endsAt: new Date(Date.parse(startsAt) + 1_800_000).toISOString() });
  expect(r.status, r.text).toBe(201);
  return r.body.data.id as string;
};

beforeAll(async () => {
  await rebuildDatabase();
  pool = new pg.Pool({ connectionString: appUrl, max: 20 });
  owner = new pg.Pool({ connectionString: ownerUrl });
  app = createApp({ logger, checks: {}, api: createApi({ observe: contract, pool, logger, ai, aiPerTenMinutes: 1000, analytics: createAnalytics({ logger }), limiter: memoryLimiter(), jwtSecret: 's'.repeat(40), cookieSecure: true }) });
  server = app.listen(0);
});
afterAll(async () => { server?.close(); await pool?.end(); await owner?.end(); });
beforeEach(async () => {
  model.steps = []; model.seen = [];
  await owner.query(`DELETE FROM agent_steps; DELETE FROM agent_runs; DELETE FROM outbox_messages WHERE appointment_id IN (SELECT id FROM appointments WHERE starts_at > now())`).catch(() => owner.query('DELETE FROM agent_steps; DELETE FROM agent_runs'));
  await owner.query(`UPDATE waitlist_entries SET status = 'cancelled', appointment_id = NULL, offer_expires_at = NULL WHERE status <> 'cancelled'`);
  await owner.query(`UPDATE appointments SET status = 'cancelled' WHERE starts_at > now() AND status IN ('held', 'booked')`);
});
const live = (list: any[]) => list.filter((a) => a.status === 'booked');

describe('planning', () => {
  it('works in steps, shows no ids to the model, and changes nothing before the approval', async () => {
    const run = await start('patient1', BOOK);
    expect(run).toMatchObject({ status: 'waiting_approval', revision: 1, proposal: { tool: 'book_appointment', doctorName: 'Dr Asha Demo', startsAt: at('09:00'), canUndo: true } });
    expect(run.steps.filter((s: any) => s.kind === 'tool').map((s: any) => [s.name, s.outcome])).toEqual([['list_doctors', 'ok'], ['find_free_times', 'ok'], ['book_appointment', 'ok']]);
    expect(live(await appointments())).toHaveLength(0);
    const sent = JSON.stringify(model.seen);
    expect(sent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(sent).not.toMatch(/Test Patient|BLR-0001|1985/);
    expect(model.seen[0].tools.map((t: any) => t.name)).not.toContain('search_hospital_rules');
    const used = (await owner.query(`SELECT * FROM ai_runs WHERE kind = 'agent' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    expect(used).toMatchObject({ outcome: 'answered', tokens_in: 300, prompt: 'agent/v1' });
  });
  it('gives problems back to the model: unknown tool, invented name, wrong value, repeated step', async () => {
    const run = await start('patient1', [{ tool: 'run_sql', args: { q: 'DROP TABLE x' } }, { tool: 'cancel_appointment', args: { appointment: 'A9' } }, { tool: 'find_free_times', args: { doctor: 'D1; --', from: 'x', days: 900 } },
      { tool: 'list_doctors' }, { tool: 'list_doctors' }, { tool: 'constructor' }, { stop: 'need_doctor' }]);
    expect(model.seen.at(-1).history.map((h: any) => h.result.code ?? 'ok')).toEqual(['UNKNOWN_TOOL', 'UNKNOWN_REFERENCE', 'BAD_ARGUMENTS', 'ok', 'BAD_ARGUMENTS', 'UNKNOWN_TOOL']);
    expect(run).toMatchObject({ status: 'needs_input', reason: 'need_doctor' });
    expect(run.choices.map((c: any) => c.doctor)).toEqual(['Dr Asha Demo', 'Dr Vikram Demo']);
  });
  it('stops after a fixed number of steps and sends the person to reception', async () => {
    const run = await start('patient1', Array(50).fill({ tool: 'nothing' }));
    expect(run).toMatchObject({ status: 'escalated', reason: 'too_many_steps', messages: [] });
    expect(model.seen).toHaveLength(LIMITS.stepsForEachTurn);
  });
  it('ends at once for an emergency', async () => {
    expect(await start('patient1', [{ refused: 'emergency' }])).toMatchObject({ status: 'refused', reason: 'emergency', messages: [] });
  });
  it('accepts only a time that is really free, and leaves out times when the patient is busy', async () => {
    await book('patient1', P1, '09:00', VIKRAM);
    const run = await start('patient1', BOOK);
    expect(run.proposal.startsAt).toBe(at('09:30'));
  });
});

describe('approval', () => {
  it('books once, also when the approval is sent five times at the same moment', async () => {
    const run = await start('patient1', BOOK);
    const all = await Promise.all(Array.from({ length: 5 }, () => approve('patient1', run)));
    expect(all.map((r) => [r.status, r.body.data?.status])).toEqual(Array(5).fill([200, 'done']));
    expect(live(await appointments())).toMatchObject([{ status: 'booked', provider_id: ASHA }]);
    expect(await row(run.id)).toMatchObject({ approved_by: seedId('BLR:user:patient1'), messages: [], history: [], refs: {} });
    const audit = (await owner.query(`SELECT action, metadata FROM audit_logs WHERE entity_id = $1 AND action = 'agent.approve' ORDER BY id`, [run.id])).rows;
    expect(audit).toHaveLength(5);
    expect(audit.filter((a) => a.metadata.replay)).toHaveLength(4);
    expect(audit.find((a) => !a.metadata.replay)!.metadata).toMatchObject({ tool: 'book_appointment', revision: 1, plan: { doctorId: ASHA } });
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'appointment.create' AND metadata->>'agentRun' = $1`, [run.id])).rowCount).toBe(1);
  });
  it('refuses an approval for something that is no longer on the screen', async () => {
    const run = await start('patient1', BOOK);
    const next = await go('patient1', run.id, [{ tool: 'book_appointment', args: { time: 'T2' } }], 'A later time please');
    expect(next).toMatchObject({ status: 'waiting_approval', revision: 2, proposal: { startsAt: at('09:30') } });
    expect(model.seen.at(-1).history.some((h: any) => h.result.code === 'DECLINED')).toBe(true);
    expect((await approve('patient1', run, 1)).body.error.code).toBe('PROPOSAL_CHANGED');
    expect(live(await appointments())).toHaveLength(0);
    expect((await approve('patient1', next)).body.data.status).toBe('done');
  });
  it('goes on safely when somebody else took the time first', async () => {
    const run = await start('patient1', BOOK);
    await book('reception.rohan', P2, '09:00');
    const r = await approve('patient1', run);
    expect(r.body.data).toMatchObject({ status: 'needs_input', reason: 'SLOT_TAKEN', proposal: null });
    expect(live(await appointments())).toHaveLength(0);
    const again = await go('patient1', run.id, [find, { tool: 'book_appointment', args: { time: 'T2' } }], 'Another time');
    expect(again.proposal.startsAt).toBe(at('09:30'));
  });
  it('moves an appointment, notices a change in the meantime, and can undo', async () => {
    const id = await book('patient1', P1, '11:00');
    const MOVE: Next[] = [{ tool: 'list_appointments' }, find, { tool: 'move_appointment', args: { appointment: 'A1', time: 'T3' } }];
    const run = await start('patient1', MOVE);
    expect(run.proposal).toMatchObject({ tool: 'move_appointment', oldStartsAt: at('11:00'), startsAt: at('10:00') });
    const done = (await approve('patient1', run)).body.data;
    expect(done.undoUntil).toBeTruthy();
    expect((await appointments()).find((a) => a.id === id).starts_at.toISOString()).toBe(at('10:00'));
    const undo = () => as('patient1', 'post', `/agent/runs/${run.id}/undo`);
    expect((await undo()).body.data.status).toBe('undone');
    expect((await undo()).body.data.status).toBe('undone');
    expect((await appointments()).find((a) => a.id === id).starts_at.toISOString()).toBe(at('11:00'));

    const second = await start('patient1', MOVE);
    await as('reception.rohan', 'post', `/appointments/${id}/reschedule`, { startsAt: at('14:00'), endsAt: at('14:30') });
    expect((await approve('patient1', second)).body.data).toMatchObject({ status: 'needs_input', reason: 'APPOINTMENT_CHANGED' });
  });
  it('cancels only after approval, says that it cannot be undone, and joins the waiting list', async () => {
    await book('patient1', P1, '11:00');
    const run = await start('patient1', [{ tool: 'list_appointments' }, { tool: 'cancel_appointment', args: { appointment: 'A1' } }]);
    expect(run.proposal.canUndo).toBe(false);
    expect((await approve('patient1', run)).body.data).toMatchObject({ status: 'done', undoUntil: null });
    expect((await as('patient1', 'post', `/agent/runs/${run.id}/undo`)).body.error.code).toBe('CANNOT_UNDO');
    expect(live(await appointments())).toHaveLength(0);
    const wait = await start('patient1', [{ tool: 'list_doctors' }, { tool: 'join_waiting_list', args: { doctor: 'D2', fromDate: monday, toDate: monday } }]);
    await approve('patient1', wait);
    const entries = async () => (await owner.query(`SELECT status FROM waitlist_entries WHERE patient_id = $1 AND provider_id = $2 ORDER BY created_at DESC LIMIT 1`, [P1, VIKRAM])).rows[0].status;
    expect(await entries()).toBe('waiting');
    await as('patient1', 'post', `/agent/runs/${wait.id}/undo`);
    expect(await entries()).toBe('cancelled');
  });
  it('is also protected by the database: no finished action without an approval by the same person', async () => {
    const run = await start('patient1', BOOK);
    await expect(pool.query(`UPDATE agent_runs SET status = 'done', result = '{}' WHERE id = $1`, [run.id])).rejects.toThrow(/agent_no_action_without_approval/);
    await expect(pool.query(`UPDATE agent_runs SET status = 'done', result = '{}', approved_at = now(), approved_by = $2 WHERE id = $1`, [run.id, seedId('BLR:user:patient2')])).rejects.toThrow(/agent_no_action_without_approval/);
    await as('patient1', 'post', `/agent/runs/${run.id}/cancel`);
    await expect(pool.query(`UPDATE agent_runs SET status = 'waiting_approval' WHERE id = $1`, [run.id])).rejects.toThrow(/cannot move/);
  });
});

describe('who may do what', () => {
  it('keeps runs private, and checks the role and the patient', async () => {
    const run = await start('patient1', BOOK);
    for (const who of ['patient2', 'reception.rohan', 'patient1@pun.example.test']) {
      expect((await approve(who, run)).status).toBe(404);
      expect((await as(who, 'get', `/agent/runs/${run.id}`)).status).toBe(404);
    }
    for (const who of ['dr.asha', 'nurse.meera', 'admin.leela']) expect((await as(who, 'post', '/agent/runs', { request: 'Book Dr Asha', patientId: P1 })).status).toBe(403);
    expect((await as('patient2', 'post', '/agent/runs', { request: 'Book Dr Asha', patientId: P1 })).status).toBe(404);
    expect((await as('reception.rohan', 'post', '/agent/runs', { request: 'Book Dr Asha' })).status).toBe(400);
    const desk = await start('reception.rohan', BOOK, { patientId: P2 });
    expect((await approve('reception.rohan', desk)).body.data.status).toBe('done');
    expect(live(await appointments(P2))).toHaveLength(1);
  });
  it('can be switched off alone, which also stops approvals', async () => {
    const run = await start('patient1', BOOK);
    await as('admin.leela', 'patch', '/ai/settings', { agentEnabled: false });
    expect((await approve('patient1', run)).body.error.code).toBe('HELPER_OFF');
    expect((await as('patient1', 'post', '/agent/runs', { request: 'Book Dr Asha' })).status).toBe(503);
    await as('admin.leela', 'patch', '/ai/settings', { agentEnabled: true });
    expect((await approve('patient1', run)).body.data.status).toBe('done');
    expect((await as('admin.leela', 'get', '/ai/status')).body.data.helper).toMatchObject({ approved: 1 });
  });
});

describe('stops and restarts', () => {
  it('goes on from the last saved step when the model comes back', async () => {
    const run = await start('patient1', [BOOK[0]!, 'down']);
    expect(run).toMatchObject({ status: 'working', reason: 'model_unavailable' });
    const later = await go('patient1', run.id, BOOK.slice(1));
    expect(later.status).toBe('waiting_approval');
    expect(later.steps.filter((s: any) => s.kind === 'tool').map((s: any) => s.name)).toEqual(['list_doctors', 'find_free_times', 'book_appointment']);
  });
  it('takes over from a process that died, but never from one that is alive', async () => {
    const run = await start('patient1', [BOOK[0]!, 'down']);
    await owner.query(`UPDATE agent_runs SET lock_token = gen_random_uuid(), locked_until = now() + interval '1 minute' WHERE id = $1`, [run.id]);
    expect((await go('patient1', run.id, BOOK.slice(1))).body.error.code).toBe('RUN_BUSY');
    await owner.query(`UPDATE agent_runs SET locked_until = now() - interval '1 second' WHERE id = $1`, [run.id]);
    expect((await go('patient1', run.id, BOOK.slice(1))).status).toBe('waiting_approval');
  });
  it('proposes nothing after the person has cancelled during the work', async () => {
    const run = await start('patient1', [BOOK[0]!, async () => {
      const { id } = (await owner.query(`SELECT id FROM agent_runs WHERE status = 'working'`)).rows[0];
      expect((await as('patient1', 'post', `/agent/runs/${id}/cancel`)).status).toBe(204);
      return find;
    }, BOOK[2]!]);
    expect(run).toMatchObject({ status: 'cancelled', proposal: null });
  });
  it('expires, and then keeps no text', async () => {
    const run = await start('patient1', BOOK);
    await owner.query(`UPDATE agent_runs SET expires_at = now() - interval '1 second' WHERE id = $1`, [run.id]);
    expect((await approve('patient1', run)).body.error.code).toBe('RUN_EXPIRED');
    expect(await expireRuns(pool)).toBe(1);
    expect(await row(run.id)).toMatchObject({ status: 'expired', messages: [], history: [], refs: {}, proposal: null });
  });
  it('replaces an older open request', async () => {
    const first = await start('patient1', BOOK);
    await start('patient1', BOOK);
    expect((await row(first.id)).status).toBe('cancelled');
    expect((await as('patient1', 'get', '/agent/runs/latest')).body.data.id).not.toBe(first.id);
  });
});

describe('MCP', () => {
  async function connect(who: string) {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${(server.address() as AddressInfo).port}/api/v1/mcp`), { requestInit: { headers: { authorization: `Bearer ${await login(who)}` } } }) as Parameters<Client['connect']>[0]);
    return client;
  }
  const code = (r: any) => JSON.parse(r.content[0].text).code;
  it('lists the tools of the role, and marks what they do', async () => {
    const { tools } = await (await connect('patient1')).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS.keys()].sort());
    expect(tools.some((t) => /approve/.test(t.name))).toBe(false);
    expect(tools.find((t) => t.name === 'cancel_appointment')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === 'list_doctors')!.annotations).toMatchObject({ readOnlyHint: true });
    expect((await (await connect('dr.asha')).listTools()).tools.map((t) => t.name)).toEqual(['search_hospital_rules']);
  });
  it('only proposes; the person approves in MediCore', async () => {
    const mcp = await connect('patient1');
    const times: any = (await mcp.callTool({ name: 'find_free_times', arguments: { doctorId: ASHA, from: monday, days: 1, at: '10:00' } })).structuredContent;
    expect(times.times[0].startsAt).toBe(at('10:00'));
    const out: any = (await mcp.callTool({ name: 'book_appointment', arguments: { doctorId: ASHA, startsAt: times.times[0].startsAt } })).structuredContent;
    expect(out.status).toBe('waiting_for_approval');
    expect(live(await appointments())).toHaveLength(0);
    const run = (await as('patient1', 'get', '/agent/runs/latest')).body.data;
    expect(run).toMatchObject({ id: out.proposalId, source: 'mcp', status: 'waiting_approval' });
    expect((await approve('patient1', run)).body.data.status).toBe('done');
    expect(live(await appointments())).toHaveLength(1);
    expect((await owner.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'mcp.tool' AND outcome = 'allowed'`)).rows[0].n).toBe(2);
  });
  it('refuses no login, other patients, other roles, wrong values and taken times', async () => {
    expect((await request(app).post('/api/v1/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
    expect((await request(app).get('/api/v1/mcp')).status).toBe(405);
    const mcp = await connect('patient1'), call = (name: string, args: object) => mcp.callTool({ name, arguments: args as Record<string, unknown> });
    expect(code(await call('list_appointments', { patientId: P2 }))).toBe('NOT_FOUND');
    expect(code(await call('find_free_times', { doctorId: ASHA, from: monday, days: 1, sql: '1=1' }))).toBe('BAD_ARGUMENTS');
    expect(code(await call('book_appointment', { doctorId: ASHA, startsAt: at('03:00') }))).toBe('NOT_AVAILABLE');
    expect(code(await call('book_appointment', { doctorId: seedId('PUN:dr.asha'), startsAt: at('10:00') }))).toBe('NOT_FOUND');
    expect(code(await call('approve', {}))).toBe('UNKNOWN_TOOL');
    expect(code(await (await connect('dr.asha')).callTool({ name: 'book_appointment', arguments: { doctorId: ASHA, startsAt: at('10:00'), patientId: P1 } }))).toBe('UNKNOWN_TOOL');
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'mcp.tool' AND outcome = 'denied'`)).rowCount).toBeGreaterThan(0);
  });
});
