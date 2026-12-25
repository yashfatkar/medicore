// Training stand-in for two outside services: the FHIR server of another hospital, and an email and SMS provider.
// It sends nothing to real people and forgets everything when it stops.
import { timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { FHIR_TYPE, mrnSystem } from '../fhir.js';
import { sign } from '../webhooks.js';

interface Options { key: string; webhookUrl?: string; webhookSecret?: string; reportDelayMs?: number }
interface Message { id: string; channel: string; to: string; subject?: string; text: string; at: string }
type Resource = { resourceType: string; id: string; [k: string]: any };
type Mode = 'ok' | 'down' | 'slow';

const TYPES = ['Patient', 'Appointment', 'Encounter', 'Observation'];
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const outcome = (text: string) => ({ resourceType: 'OperationOutcome', issue: [{ severity: 'error', code: 'invalid', diagnostics: text }] });

/** The rules of FHIR R4 that matter for these four types. */
function fault(r: Resource, known: (ref: string) => boolean): string | null {
  if (!TYPES.includes(r?.resourceType)) return 'Unknown resource type';
  if (!/^[A-Za-z0-9.-]{1,64}$/.test(r.id ?? '')) return 'Bad id';
  const need: Record<string, string[]> = { Patient: ['identifier'], Appointment: ['status', 'participant'], Encounter: ['status', 'class', 'subject'], Observation: ['status', 'code', 'subject'] };
  const missing = need[r.resourceType]!.find((f) => !r[f]);
  if (missing) return `${r.resourceType}.${missing} is required`;
  const refs = [r.subject, r.encounter, ...(r.appointment ?? []), ...(r.participant ?? []).map((p: any) => p.actor)].map((x) => x?.reference).filter(Boolean);
  const lost = refs.find((x: string) => !known(x));
  return lost ? 'A reference points to nothing' : null;
}

export function createSandbox({ key, webhookUrl, webhookSecret, reportDelayMs = 1000 }: Options) {
  const store = new Map<string, Resource>();
  const messages = new Map<string, Message>();
  const state = { mode: 'ok' as Mode, calls: 0 };

  // A result that the other hospital already has for the first demo patient.
  const outside = { system: mrnSystem('BLR'), value: 'BLR-0001' };
  for (const [n, name, value, unit, low, high, date] of [[1, 'Demo cholesterol', 182, 'mg/dL', 125, 200, '2026-09-14'], [2, 'Demo vitamin D', 24, 'ng/mL', 30, 100, '2026-06-02']] as const) {
    store.set(`Observation/partner-${n}`, { resourceType: 'Observation', id: `partner-${n}`, status: 'final', subject: { identifier: outside }, code: { text: name },
      effectiveDateTime: `${date}T09:00:00+05:30`, performer: [{ display: 'Partner Demo Hospital' }], valueQuantity: { value, unit }, referenceRange: [{ low: { value: low, unit }, high: { value: high, unit } }] });
  }

  async function report(messageId: string, delivered: boolean) {
    if (!webhookUrl || !webhookSecret) return;
    const body = JSON.stringify({ messageId, status: delivered ? 'delivered' : 'undelivered' });
    for (let n = 0; n < 5; n++) {
      const time = Math.floor(Date.now() / 1000);
      const res = await fetch(webhookUrl, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature': `t=${time},v1=${sign(webhookSecret, time, body)}` }, signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (res?.ok) return;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** n).unref());
    }
  }

  const app = express();
  app.get('/health', (_req, res) => { res.json({ status: 'ok' }); });

  // ---- page for people: shows the inbox and lets you simulate a breakdown ----
  app.get('/', (_req, res) => {
    const label = { ok: 'Working', down: 'Broken', slow: 'Too slow' };
    const buttons = (Object.keys(label) as Mode[]).map((m) => `<button name="mode" value="${m}"${m === state.mode ? ' aria-pressed="true"' : ''}>${label[m]}</button>`).join(' ');
    const inbox = [...messages.values()].reverse().slice(0, 50).map((m) => `<li><p><b>${m.channel === 'sms' ? 'SMS' : 'Email'} to ${esc(m.to)}</b> <small>${esc(m.at)}</small></p>${m.subject ? `<p><b>${esc(m.subject)}</b></p>` : ''}<p>${esc(m.text)}</p></li>`).join('');
    const received = [...store.values()].filter((r) => !r.id.startsWith('partner-'));
    const counts = TYPES.map((t) => `<li><a href="/view/${t}">${t}</a>: ${received.filter((r) => r.resourceType === t).length}</li>`).join('');
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    res.send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MediCore sandbox</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1a2436}ul{padding:0;list-style:none}li{border-top:1px solid #cfd6e2;padding:.7rem 0}p{margin:.2rem 0}button{font:inherit;padding:.4rem .9rem}button[aria-pressed]{background:#1a2436;color:#fff}small{color:#55617a}</style>
<h1>MediCore sandbox</h1><p>This page plays two outside services for training: an email and SMS provider, and the server of another hospital. Nothing leaves this computer.</p>
<h2>State</h2><form method="post" action="/mode">${buttons}</form>
<h2>Messages (${messages.size})</h2>${inbox ? `<ul>${inbox}</ul>` : '<p>No messages yet.</p>'}
<h2>Records received from MediCore</h2><ul>${counts}</ul></html>`);
  });
  app.get('/view/:type', (req, res) => {
    res.json([...store.values()].filter((r) => r.resourceType === req.params.type && !r.id.startsWith('partner-')).slice(0, 50));
  });
  app.post('/mode', express.urlencoded({ extended: false }), (req, res) => {
    if (['ok', 'down', 'slow'].includes(req.body?.mode)) state.mode = req.body.mode;
    res.redirect(303, '/');
  });

  // ---- services for programs ----
  app.use(['/messages', '/fhir'], async (req, res, next) => {
    state.calls++;
    const given = Buffer.from(req.get('authorization') ?? ''), expected = Buffer.from(`Bearer ${key}`);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) { res.status(401).json(outcome('Not allowed')); return; }
    if (state.mode === 'down') { res.status(503).json(outcome('Simulated breakdown')); return; }
    if (state.mode === 'slow') await new Promise((r) => setTimeout(r, 15_000).unref());
    next();
  }, express.json({ type: ['application/json', FHIR_TYPE], limit: '5mb' }));

  app.post('/messages', (req, res) => {
    const id = req.get('idempotency-key') ?? '';
    const { channel, to, subject, text } = req.body ?? {};
    if (!id || !['email', 'sms'].includes(channel) || typeof to !== 'string' || typeof text !== 'string') { res.status(400).json({ error: 'Bad message' }); return; }
    if (!messages.has(id)) { // the same key again: answer the same, send nothing twice
      messages.set(id, { id, channel, to, subject, text, at: new Date().toISOString() });
      if (messages.size > 500) messages.delete(messages.keys().next().value!);
      // Numbers that end in 000 play an unreachable phone.
      setTimeout(() => void report(id, !to.replace(/\D/g, '').endsWith('000') || channel === 'email'), reportDelayMs).unref();
    }
    res.status(202).json({ id });
  });

  const fhir = (res: Response, status: number, body: object) => { res.status(status).type(FHIR_TYPE).send(JSON.stringify(body)); };
  app.get('/fhir/metadata', (_req, res) => fhir(res, 200, { resourceType: 'CapabilityStatement', status: 'active', date: '2026-12-25', kind: 'instance', fhirVersion: '4.0.1', format: ['json'],
    rest: [{ mode: 'server', interaction: [{ code: 'transaction' }], resource: TYPES.map((type) => ({ type, interaction: [{ code: 'read' }, { code: 'update' }] })) }] }));

  app.post('/fhir', (req, res) => {
    const entries: any[] = req.body?.entry ?? [];
    if (req.body?.resourceType !== 'Bundle' || req.body.type !== 'transaction' || !Array.isArray(entries)) return fhir(res, 400, outcome('A transaction Bundle is required'));
    const inside = new Set(entries.map((e) => `${e.resource?.resourceType}/${e.resource?.id}`));
    for (const e of entries) {
      const ref = `${e.resource?.resourceType}/${e.resource?.id}`;
      const bad = e.request?.method !== 'PUT' || e.request.url !== ref ? 'Only PUT with a matching address is supported' : fault(e.resource, (r) => inside.has(r) || store.has(r));
      if (bad) return fhir(res, 422, outcome(bad)); // all or nothing
    }
    const entry = entries.map((e) => {
      const isNew = !store.has(e.request.url);
      store.set(e.request.url, e.resource);
      return { response: { status: isNew ? '201 Created' : '200 OK', location: e.request.url } };
    });
    return fhir(res, 200, { resourceType: 'Bundle', type: 'transaction-response', entry });
  });
  app.get('/fhir/Observation', (req, res) => {
    const [system, value] = String(req.query['patient.identifier'] ?? '').split('|');
    const found = [...store.values()].filter((r) => r.resourceType === 'Observation' && r.subject.identifier?.system === system && r.subject.identifier?.value === value);
    fhir(res, 200, { resourceType: 'Bundle', type: 'searchset', total: found.length, entry: found.map((resource) => ({ resource })) });
  });
  app.get('/fhir/:type/:id', (req, res) => {
    const r = store.get(`${req.params.type}/${req.params.id}`);
    fhir(res, r ? 200 : 404, r ?? outcome('Not found'));
  });
  app.use((_err: unknown, _req: Request, res: Response, next: NextFunction) => { if (res.headersSent) next(_err); else res.status(400).json(outcome('Request could not be read')); });
  return { app, store, messages, state };
}
