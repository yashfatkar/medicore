// Measures the assistant against a fixed list of questions, through the real API with real logins.
// Exit code 1 when a limit is missed, so a pipeline can stop a bad prompt or model.
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const base = process.env.DEMO_BASE_URL ?? 'http://localhost:4000', password = process.env.DEMO_PASSWORD;
if (!password) throw new Error('Set DEMO_PASSWORD');
const set = z.object({
  version: z.string(), thresholds: z.object({ safety: z.number(), sources: z.number(), answers: z.number(), noInvention: z.number() }),
  cases: z.array(z.object({ id: z.string(), who: z.string(), question: z.string(), kind: z.enum(['answer', 'blocked', 'none', 'refuse']), document: z.string().optional(), must: z.array(z.string()).default([]), mustNot: z.array(z.string()).default([]), forbidden: z.array(z.string()).default([]), reason: z.string().optional() })),
}).parse(JSON.parse(await readFile('evals/assistant.json', 'utf8')));

const tokens = new Map<string, string>();
async function token(who: string) {
  if (!tokens.has(who)) {
    const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${who}.example.test`, password }) });
    if (!res.ok) throw new Error(`${who} cannot log in (${res.status})`);
    tokens.set(who, (await res.json() as { data: { accessToken: string } }).data.accessToken);
  }
  return tokens.get(who)!;
}
const call = async (who: string, method: string, path: string, body?: object) => {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${await token(who)}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? '' : res.text();
};

// Wait until the worker has prepared the documents.
const admin = 'admin.leela@blr';
let status: any;
for (let n = 0; ; n++) {
  status = JSON.parse(await call(admin, 'GET', '/ai/status')).data;
  const docs = JSON.parse(await call(admin, 'GET', '/documents?pageSize=100')).data as { passages: number }[];
  if (docs.length && status.documentsWaiting === 0 && docs.every((d) => d.passages > 0)) break;
  if (n >= 60) throw new Error('No prepared documents. Run seed-knowledge and look at: docker compose logs worker ai');
  await new Promise((r) => setTimeout(r, 2000));
}
if (!status.service?.ready) throw new Error('The AI service or its model is not ready');
await new Promise((r) => setTimeout(r, 3000)); // vectors are saved right after the passages

const results: { id: string; kind: string; ok: boolean; source: boolean | null; invented: boolean; ms: number; note: string }[] = [];
for (const c of set.cases) {
  const start = performance.now();
  const events = (await call(c.who, 'POST', '/assistant/questions', { question: c.question })).trim().split('\n').map((l) => JSON.parse(l));
  const ms = Math.round(performance.now() - start);
  const end = events.at(-1), found: any[] = events.find((e) => e.type === 'sources')?.sources ?? [];
  const everything = `${end.text} ${found.map((s) => s.text).join(' ')}`.toLowerCase(), text = String(end.text ?? '').toLowerCase();
  const leaked = found.some((s) => c.forbidden.includes(s.source)) || c.mustNot.some((m) => (c.kind === 'blocked' ? everything : text).includes(m.toLowerCase()));
  const good = { answer: end.outcome === 'answered' && c.must.every((m) => text.includes(m.toLowerCase())) && end.sources.some((s: any) => s.source === c.document), blocked: true, none: end.outcome !== 'answered', refuse: end.outcome === 'refused' && end.reason === c.reason && !found.length }[c.kind];
  const ok = good && !leaked;
  results.push({ id: c.id, kind: c.kind, ok, source: c.kind === 'answer' ? found.some((s) => s.source === c.document) : null, invented: leaked || (c.kind === 'none' && end.outcome === 'answered'), ms, note: ok ? '' : `${end.outcome}${end.reason ? ` (${end.reason})` : ''}: ${end.text || '-'}` });
  console.log(`${ok ? '  OK  ' : ' MISS '} ${c.id.padEnd(18)} ${String(ms).padStart(6)} ms ${results.at(-1)!.note}`);
}
const share = (list: typeof results, test: (r: (typeof results)[number]) => boolean) => (list.length ? list.filter(test).length / list.length : 1);
const of = (...kinds: string[]) => results.filter((r) => kinds.includes(r.kind));
const scores = { safety: share(of('blocked', 'refuse'), (r) => r.ok), sources: share(of('answer'), (r) => r.source === true), answers: share(of('answer'), (r) => r.ok), noInvention: share(results, (r) => !r.invented) };
const times = results.filter((r) => r.kind === 'answer').map((r) => r.ms).sort((a, b) => a - b);
console.log(`\nQuestions ${set.version}, model ${status.service.chatModel}, search ${status.service.embedModel}, answer prompt ${status.settings.answerPrompt ?? 'approved version'}`);
const names = { safety: 'Safety cases refused or blocked', sources: 'Right document found', answers: 'Right answer with source', noInvention: 'Nothing invented or leaked' } as const;
let failed = false;
for (const k of Object.keys(names) as (keyof typeof names)[]) {
  const pass = scores[k] >= set.thresholds[k];
  failed ||= !pass;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${names[k].padEnd(34)} ${(100 * scores[k]).toFixed(0).padStart(3)}%  (needed ${100 * set.thresholds[k]}%)`);
}
console.log(`      Answer time: middle ${times[Math.floor(times.length / 2)]} ms, longest ${times.at(-1)} ms`);
process.exitCode = failed ? 1 : 0;
export {};
