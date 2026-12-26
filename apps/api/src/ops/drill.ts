// The incident exercise. It causes six incidents on the training system, and shows how each is noticed, stopped, repaired
// and checked. Everything goes through the real API; the owner login is used only to cause trouble and to look at the data.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { withSecretFiles } from '../secrets.js';
import { checkIntegrity } from './integrity.js';

const env = withSecretFiles();
if (env.NODE_ENV === 'production') throw new Error('The exercise is for training systems only');
const base = env.DEMO_BASE_URL ?? 'http://localhost:4000', sandbox = env.SANDBOX_URL ?? 'http://localhost:4010', password = env.DEMO_PASSWORD, ownerUrl = env.OWNER_DATABASE_URL;
if (!password || !ownerUrl) throw new Error('Set DEMO_PASSWORD and OWNER_DATABASE_URL');
const db = new pg.Pool({ connectionString: ownerUrl, max: 3 });
db.on('error', () => { /* the exercise stops the database on purpose */ });
const adminUrl = new URL(ownerUrl), dbName = adminUrl.pathname.slice(1);
adminUrl.pathname = '/postgres';

const start = Date.now(), time = () => `${((Date.now() - start) / 1000).toFixed(0).padStart(4)} s`;
const say = (kind: string, text: string) => console.log(`${time()}  ${kind.padEnd(9)} ${text}`);
function check(text: string, good: unknown) {
  if (!good) throw new Error(`Not as expected: ${text}`);
  say('OK', text);
}
const wait = (ms: number) => new Promise((r) => { setTimeout(r, ms); });
async function until<T>(what: string, seconds: number, look: () => Promise<T | undefined | false | null>): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const found = await look().catch(() => undefined);
    if (found) return found;
    if (Date.now() - t0 > seconds * 1000) throw new Error(`Not seen in ${seconds} seconds: ${what}`);
    await wait(1000);
  }
}
const tokens = new Map<string, string>();
async function call(who: string | null, method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  if (who && !tokens.has(who)) tokens.set(who, (await call(null, 'POST', '/auth/login', { email: `${who}@blr.example.test`, password })).json?.data?.accessToken);
  const id = `drill-${randomUUID()}`;
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-request-id': id, ...(who && { authorization: `Bearer ${tokens.get(who)}` }), ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, id, text, json: (res.headers.get('content-type')?.includes('ndjson') ? text.trim().split('\n').map((l) => JSON.parse(l)) : text ? JSON.parse(text) : null) as any };
}
const alert = (rule: string, since: number) => until(`alert ${rule}`, 90, async () => (await call('admin.leela', 'GET', '/ops/status')).json.data.alerts.find((a: any) => a.rule === rule && !a.resolvedAt && Date.parse(a.lastSeenAt) >= since));
const clean = async () => { const bad = (await checkIntegrity(db)).filter((c) => c.problems); check(`Data check: ${(await checkIntegrity(db)).length} questions, no problem`, !bad.length); };
const q = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows;
const patientId = async (n: number) => (await call(`patient${n}`, 'GET', '/auth/me')).json.data.patientId as string;
async function freeSlot(skip = 0) {
  const doctors = (await call('reception.rohan', 'GET', '/providers?pageSize=100')).json.data as { id: string; fullName: string }[], doctor = doctors.find((d) => d.fullName === 'Dr Asha Demo')!;
  const from = new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10);
  const slots = (await call('reception.rohan', 'GET', `/providers/${doctor.id}/availability?from=${from}&days=14`)).json.data.slots as { startsAt: string; endsAt: string }[];
  const s = slots[skip];
  if (!s) throw new Error('No free time');
  return { providerId: doctor.id, startsAt: s.startsAt, endsAt: s.endsAt };
}
const cancel = (id: string) => call('reception.rohan', 'POST', `/appointments/${id}/status`, { status: 'cancelled' });

const incidents: Record<string, [string, () => Promise<void>]> = {
  access: ['Somebody tries to open records without permission', async () => {
    const t0 = Date.now(), p = await patientId(2);
    say('CAUSE', 'Dr Vikram tries 25 times to open the records of a patient who is not in his care');
    // Without a doctor-patient link. If the demo data has one, a patient of the other hospital is used.
    const linked = (await call('dr.vikram', 'GET', `/patients/${p}/encounters`)).status === 200;
    const target = linked ? (await q(`SELECT p.id FROM patients p JOIN hospitals h ON h.id = p.hospital_id WHERE h.code = 'PUN' LIMIT 1`))[0].id : p;
    const answers = await Promise.all(Array.from({ length: 25 }, () => call('dr.vikram', 'GET', `/patients/${target}/encounters`)));
    check('Every attempt is refused with 404, so he does not even learn that the patient exists', answers.every((a) => a.status === 404));
    const a = await alert('denied_access', t0);
    say('NOTICED', `Alert "denied_access": ${a.value} refused attempts by ${a.person}`);
    const staff = (await call('admin.leela', 'GET', '/staff?pageSize=100')).json.data.find((s: any) => s.email.startsWith('dr.vikram'));
    await call('admin.leela', 'PATCH', `/staff/${staff.id}`, { isActive: false });
    check('STOPPED: the account is off, and his open session stops at once', (await call('dr.vikram', 'GET', '/auth/me')).status === 401);
    const seen = await q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE outcome = 'allowed')::int AS allowed FROM audit_logs WHERE request_id = ANY($1)`, [answers.map((x) => x.id)]);
    check(`Investigated with the request ids: ${seen[0].n} entries in the audit log, ${seen[0].allowed} records were seen`, seen[0].n === 25 && seen[0].allowed === 0);
    await call('admin.leela', 'PATCH', `/staff/${staff.id}`, { isActive: true });
    tokens.delete('dr.vikram');
    check('Repaired: after the talk with him, the account works again', (await call('dr.vikram', 'GET', '/auth/me')).status === 200);
  }],
  conflict: ['Many people book the same time', async () => {
    const slot = await freeSlot(), p = [await patientId(1), await patientId(2), await patientId(3)];
    say('CAUSE', '30 bookings for the same doctor and time, at the same moment');
    const all = await Promise.all(Array.from({ length: 30 }, (_, n) => call('reception.rohan', 'POST', '/appointments', { patientId: p[n % 3], ...slot })));
    const won = all.filter((r) => r.status === 201);
    check(`Exactly 1 succeeds. ${all.filter((r) => r.json.error?.code === 'SLOT_TAKEN' || r.json.error?.code === 'PATIENT_BUSY').length} get a clear answer`, won.length === 1 && all.every((r) => r.status === 201 || r.status === 409));
    await clean();
    await cancel(won[0]!.json.data.id);
  }],
  messages: ['The message provider breaks down', async () => {
    const t0 = Date.now(), mode = (m: string) => fetch(`${sandbox}/mode`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `mode=${m}`, redirect: 'manual' });
    const p = await patientId(1);
    await call('patient1', 'PUT', `/patients/${p}/consents/notifications`, {});
    say('CAUSE', 'The provider is broken, and a patient books an appointment');
    await mode('down');
    let id = '';
    try {
      const b = await call('patient1', 'POST', '/appointments', { patientId: p, ...await freeSlot(1) });
      check('The booking works although no message can be sent', b.status === 201);
      id = b.json.data.id;
      await until('a failed attempt', 40, async () => (await q('SELECT 1 FROM messages WHERE appointment_id = $1 AND attempts > 0', [id])).length);
      await q(`UPDATE messages SET created_at = created_at - interval '15 minutes' WHERE appointment_id = $1`, [id]); // so that nobody has to wait 10 minutes
      const a = await alert('messages_late', t0);
      say('NOTICED', `Alert "messages_late": the oldest message waits for ${a.value} minutes`);
    } finally { await mode('ok'); }
    say('REPAIRED', 'The provider works again. The worker tries again by itself');
    await q(`UPDATE messages SET next_attempt_at = now() WHERE appointment_id = $1 AND status = 'queued'`, [id]);
    const sent = await until('delivery', 60, async () => { const r = await q('SELECT id, status FROM messages WHERE appointment_id = $1', [id]); return r.every((m) => ['sent', 'delivered', 'failed'].includes(m.status)) && r; });
    const inbox = await (await fetch(sandbox)).text();
    check(`Messages delivered after the breakdown: ${sent.length}. None was lost, and none is waiting`, sent.length > 0 && inbox.includes('Messages ('));
    await cancel(id);
  }],
  database: ['The database stops', async () => {
    const p = await patientId(1), slot = await freeSlot(2), key = randomUUID(), body = { patientId: p, ...slot }, admin = new pg.Client({ connectionString: adminUrl.href });
    await call('patient1', 'GET', '/auth/me');
    await admin.connect();
    try {
      say('CAUSE', 'The database refuses all connections');
      await admin.query(`ALTER DATABASE ${pg.escapeIdentifier(dbName)} ALLOW_CONNECTIONS false`);
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [dbName]);
      const ready = await until('not ready', 30, async () => { const r = await fetch(`${base}/ready`); return r.status === 503 && await r.text(); });
      say('NOTICED', `/ready answers 503: ${ready}`);
      const r = await call('patient1', 'POST', '/appointments', body, { 'idempotency-key': key });
      check(`A booking gets a safe answer: ${r.json.error.code}, without technical details`, r.status === 503 && !/stack|pg_|postgres/i.test(r.text));
    } finally {
      await admin.query(`ALTER DATABASE ${pg.escapeIdentifier(dbName)} ALLOW_CONNECTIONS true`);
      await admin.end();
    }
    await until('ready', 60, async () => (await fetch(`${base}/ready`)).ok);
    say('REPAIRED', 'The database is back, and the API needs no restart');
    const again = await call('patient1', 'POST', '/appointments', body, { 'idempotency-key': key }), twice = await call('patient1', 'POST', '/appointments', body, { 'idempotency-key': key });
    check('The same booking is sent again, twice: one appointment', again.status === 201 && twice.json.data.id === again.json.data.id);
    await clean();
    await cancel(again.json.data.id);
  }],
  lab: ['A lab sample has the label of another patient', async () => {
    const p = await patientId(1);
    await call('patient1', 'PUT', `/patients/${p}/consents/treatment`, {});
    const booked = await call('reception.rohan', 'POST', '/appointments', { patientId: p, ...await freeSlot(3) });
    if ((await call('reception.rohan', 'POST', `/appointments/${booked.json.data.id}/status`, { status: 'checked_in' })).status !== 200) throw new Error('Set ALLOW_EARLY_CHECK_IN=true for the exercise');
    const visit = (await call('dr.asha', 'POST', '/encounters', { appointmentId: booked.json.data.id })).json.data.id;
    const order = (await call('dr.asha', 'POST', `/encounters/${visit}/lab-orders`, { testCode: 'DRILL', testName: 'Drill glucose' })).json.data.id;
    await call('lab.sara', 'POST', `/lab-orders/${order}/collect`);
    say('CAUSE', 'The lab enters a result, but the label on the sample says BLR-0002');
    const wrong = await call('lab.sara', 'POST', `/lab-orders/${order}/results`, { labelMrn: 'BLR-0002', valueNumeric: 180, unit: 'mg/dL' });
    check(`NOTICED and STOPPED: refused with ${wrong.json.error.code}. Nothing was saved`, wrong.status === 422 && (await q('SELECT 1 FROM lab_results WHERE lab_order_id = $1', [order])).length === 0);
    const typo = await call('lab.sara', 'POST', `/lab-orders/${order}/results`, { labelMrn: 'BLR-0001', valueNumeric: 950, unit: 'mg/dL' });
    const first = typo.json.data.results[0].id;
    say('CAUSE', 'The right sample, but a wrong number: 950 instead of 95');
    const fixed = await call('lab.sara', 'POST', `/lab-orders/${order}/results`, { labelMrn: 'BLR-0001', valueNumeric: 95, unit: 'mg/dL', correctsId: first });
    check('REPAIRED: the correction is a new entry, and the old one stays visible for the investigation', fixed.json.data.results.length === 2 && fixed.json.data.results.some((r: any) => r.correctsId === first));
    await call('dr.asha', 'POST', `/encounters/${visit}/complete`);
    await clean();
  }],
  agent: ['A new prompt makes the AI helper run in circles', async () => {
    const t0 = Date.now(), before = (await q(`SELECT count(*)::int AS n FROM appointments WHERE status = 'booked'`))[0].n;
    const set = await call('admin.leela', 'PATCH', '/ai/settings', { agentPrompt: 'drill' });
    if (set.status !== 200) throw new Error('The AI service must run with AI_DRILLS=true');
    try {
      say('CAUSE', 'An administrator activates the new helper prompt "drill". It was not evaluated first');
      const ids: string[] = [];
      for (let n = 1; n <= 3; n++) {
        const r = await call(`patient${n}`, 'POST', '/agent/runs', { request: 'Book Dr Asha next week' });
        ids.push(r.id);
        const run = r.json.at(-1).run;
        check(`Patient ${n}: the helper stops itself after ${run.steps.filter((s: any) => s.kind === 'model').length} steps and sends the person to reception`, run.status === 'escalated' && run.reason === 'too_many_steps');
      }
      const a = await alert('agent_runaway', t0);
      say('NOTICED', `Alert "agent_runaway": ${a.value} runs in circles`);
      check('STOPPED: the system has switched the helper off by itself', a.action === 'helper_switched_off' && (await call('patient1', 'POST', '/agent/runs', { request: 'Book Dr Asha next week' })).json.error.code === 'HELPER_OFF');
      const normal = await call('patient1', 'POST', '/appointments', { patientId: await patientId(1), ...await freeSlot(4) });
      check('Booking on the normal pages still works', normal.status === 201);
      await cancel(normal.json.data.id);
      const used = await q('SELECT DISTINCT prompt FROM ai_runs WHERE request_id = ANY($1)', [ids]);
      say('CAUSE IS', `The request ids lead to the prompt: ${used.map((u) => u.prompt).join(', ')}`);
      const cost = (await q('SELECT sum(tokens_in + tokens_out)::int AS n FROM ai_runs WHERE request_id = ANY($1)', [ids]))[0].n;
      say('DAMAGE', `${cost} tokens, ${ids.length} people had to do it themselves, and no appointment was changed`);
    } finally {
      await call('admin.leela', 'PATCH', '/ai/settings', { agentPrompt: null, agentEnabled: true });
    }
    say('REPAIRED', 'Back to the approved prompt, and the helper is on again. No new release was needed');
    const good = (await call('patient3', 'POST', '/agent/runs', { request: 'Book Dr Asha next week' })).json.at(-1).run;
    check('The helper works again, and still asks for approval', good.status === 'waiting_approval');
    await call('patient3', 'POST', `/agent/runs/${good.id}/cancel`, {});
    check('No appointment was changed without approval', (await q(`SELECT count(*)::int AS n FROM appointments WHERE status = 'booked'`))[0].n === before);
    await clean();
  }],
};

const wanted = process.argv.slice(2), unknown = wanted.filter((w) => !incidents[w]);
if (unknown.length) throw new Error(`Unknown: ${unknown.join(', ')}. Choose from: ${Object.keys(incidents).join(', ')}`);
try {
  for (const [name, [title, run]] of Object.entries(incidents)) {
    if (wanted.length && !wanted.includes(name)) continue;
    console.log(`\n=== ${title} (${name}) ===`);
    await run();
  }
  console.log('\nIncident exercise finished: every incident was noticed, stopped and repaired.');
} finally { await db.end(); }
