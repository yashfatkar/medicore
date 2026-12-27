// The assistant, the patient overview, approved documents and the controls for administrators.
import type pg from 'pg';
import { z } from 'zod';
import { activeConsent, requirePatientAccess, type Me } from '../access.js';
import { one, rows, type Queryable, type Row } from '../db.js';
import { AppError, conflict, Denied, notFound } from '../errors.js';
import { created, idParam, limits, ok, paged, pageQuery, type Route, type Stream } from '../http.js';
import type { RateLimiter } from '../rate-limit.js';
import { AiProblem, shapes, type AiClient } from './client.js';
import { contentHash, searchByMeaning, searchByWords, type Passage } from './knowledge.js';

interface Deps { pool: pg.Pool; ai: AiClient; limiter: RateLimiter; perTenMinutes: number }
type Outcome = 'answered' | 'not_found' | 'refused' | 'sources_only' | 'cancelled' | 'failed';
interface RunLog { kind: 'answer' | 'summary'; outcome: Outcome; reason?: string; documents?: string[]; score?: number; run?: { model: string; prompt: string; tokensIn: number; tokensOut: number } }

const roles = z.enum(['patient', 'receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'administrator']);

export function aiRoutes(route: Route, stream: Stream, { pool, ai, limiter, perTenMinutes }: Deps) {
  const settings = async (hospitalId: string) => (await one(pool, `SELECT coalesce(s.enabled, true) AS enabled, s.answer_prompt, s.summary_prompt, coalesce(s.daily_tokens, 200000) AS daily_tokens,
      (SELECT coalesce(sum(tokens_in + tokens_out), 0)::bigint FROM ai_runs r WHERE r.hospital_id = h.id
        AND r.created_at >= (now() AT TIME ZONE h.time_zone)::date::timestamp AT TIME ZONE h.time_zone) AS used_today
    FROM hospitals h LEFT JOIN ai_settings s ON s.hospital_id = h.id WHERE h.id = $1`, [hospitalId]))!;

  /** Switch, budget and speed limit, checked before any work. */
  async function requireAi(me: Me): Promise<Row> {
    const s = await settings(me.hospitalId);
    if (!s.enabled) throw new AppError(503, 'ASSISTANT_OFF', 'The assistant is switched off. Everything else works as usual');
    if (s.usedToday >= s.dailyTokens) throw new AppError(503, 'ASSISTANT_BUDGET', 'The assistant has reached its limit for today. Everything else works as usual');
    if (await limiter.hit(`ai:${me.userId}`, 600) > perTenMinutes) throw new AppError(429, 'TOO_MANY_QUESTIONS', 'You have asked many questions. Try again in a few minutes');
    return s;
  }
  const save = async (me: Me, requestId: string, start: number, r: RunLog) => (await one(pool, `INSERT INTO ai_runs
      (hospital_id, user_id, kind, outcome, reason, model, prompt, document_ids, best_score, tokens_in, tokens_out, ms, request_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
  [me.hospitalId, me.userId, r.kind, r.outcome, r.reason ?? null, r.run?.model ?? null, r.run?.prompt ?? null, r.documents ?? [], r.score ?? null,
    r.run?.tokensIn ?? 0, r.run?.tokensOut ?? 0, Math.round(performance.now() - start), requestId]))!.id as string;
  /** The service may be missing, but a cancelled request must stop at once. */
  const orNull = async <T>(work: Promise<T>): Promise<T | null> => {
    try { return await work; } catch (err) {
      if (!(err instanceof AiProblem) || err.code === 'cancelled') throw err;
      return null;
    }
  };

  stream('/assistant/questions', {
    action: 'assistant.ask', roles: 'any', body: z.strictObject({ question: z.string().trim().min(3).max(500) }),
  }, async ({ me, body, begin, send, signal, requestId }) => {
    const start = performance.now(), s = await requireAi(me);
    await begin({});
    const log: RunLog = { kind: 'answer', outcome: 'failed' };
    try {
      send({ type: 'step', step: 'searching' });
      const q = await orNull(ai.call('/v1/question', { question: body.question }, shapes.question, { requestId, signal, timeoutMs: 60_000 }));
      if (q && q.decision !== 'ok') {
        Object.assign(log, { outcome: 'refused', reason: q.decision });
        return send({ type: 'answer', runId: await save(me, requestId, start, log), outcome: 'refused', reason: q.decision, text: '', sources: [] });
      }
      const found: Passage[] = q ? await searchByMeaning(pool, me, q.embedModel!, q.vector!, q.minScore!) : await searchByWords(pool, me, body.question);
      const show = (list: Passage[]) => list.map(({ documentId, title, source, version, heading, text }) => ({ documentId, title, source, version, heading, text }));
      log.score = found[0]?.score;
      if (!found.length) {
        log.outcome = 'not_found';
        return send({ type: 'answer', runId: await save(me, requestId, start, log), outcome: 'not_found', text: '', sources: [] });
      }
      // The sources appear at once. The answer follows only after it was checked, so nothing unchecked is ever shown.
      send({ type: 'sources', sources: show(found) });
      const a = q && await orNull(ai.call('/v1/answer', { question: body.question, prompt: s.answerPrompt, passages: found.map((p) => ({ title: p.title, heading: p.heading, text: p.text })) }, shapes.answer, { requestId, signal }));
      log.run = a?.run;
      const used = a?.outcome === 'answered' ? a.passages.map((n) => found[n - 1]).filter((p): p is Passage => !!p) : [];
      if (a?.outcome === 'answered' && used.length) log.outcome = 'answered';
      else if (a?.outcome === 'not_found') log.outcome = 'not_found';
      else { log.outcome = 'sources_only'; log.reason = a ? 'not_supported' : 'model_unavailable'; }
      const shown = log.outcome === 'answered' ? used : log.outcome === 'sources_only' ? found : [];
      log.documents = [...new Set(shown.map((p) => p.documentId))];
      send({ type: 'answer', runId: await save(me, requestId, start, log), outcome: log.outcome, text: log.outcome === 'answered' ? a!.answer : '', sources: show(shown) });
    } catch (err) {
      await save(me, requestId, start, { ...log, outcome: signal.aborted ? 'cancelled' : 'failed' });
      if (!signal.aborted) throw err;
    }
  });

  stream('/patients/:id/overview', { action: 'assistant.overview', roles: ['doctor', 'nurse'], params: idParam },
    async ({ me, params: { id }, begin, send, signal, requestId }) => {
      const start = performance.now(), s = await requireAi(me);
      await requirePatientAccess(pool, me, id, 'clinical');
      if (!(await one(pool, `SELECT ${activeConsent('$1::uuid', 'ai_assistance')} AS yes`, [id]))!.yes) {
        throw new Denied(403, 'AI_CONSENT_REQUIRED', 'The patient has not agreed that AI may use the records', 'no_ai_consent', { patientId: id });
      }
      const facts = await patientFacts(pool, id);
      await begin({ patientId: id, metadata: { facts: facts.length } });
      const log: RunLog = { kind: 'summary', outcome: 'failed' };
      try {
        send({ type: 'facts', facts });
        if (!facts.length) return send({ type: 'overview', runId: await save(me, requestId, start, { ...log, outcome: 'not_found' }), outcome: 'not_found', sentences: [], leftOut: 0 });
        const a = await orNull(ai.call('/v1/summary', { facts, prompt: s.summaryPrompt }, shapes.summary, { requestId, signal }));
        log.run = a?.run;
        log.outcome = a?.outcome === 'answered' ? 'answered' : 'sources_only';
        if (log.outcome === 'sources_only') log.reason = a ? 'not_supported' : 'model_unavailable';
        send({ type: 'overview', runId: await save(me, requestId, start, log), outcome: log.outcome, sentences: a?.outcome === 'answered' ? a.sentences : [], leftOut: a?.leftOut ?? 0 });
      } catch (err) {
        await save(me, requestId, start, { ...log, outcome: signal.aborted ? 'cancelled' : 'failed' });
        if (!signal.aborted) throw err;
      }
    });

  route('put', '/assistant/runs/:id/feedback', {
    action: 'assistant.feedback', roles: 'any', params: idParam, body: z.strictObject({ helpful: z.boolean(), comment: z.string().trim().max(500).optional() }),
  }, async ({ db, me, params: { id }, body }) => {
    if (!await one(db, 'SELECT 1 FROM ai_runs WHERE id = $1 AND user_id = $2', [id, me.userId])) throw notFound();
    await db.query(`INSERT INTO ai_feedback (run_id, helpful, comment) VALUES ($1, $2, $3)
      ON CONFLICT (run_id) DO UPDATE SET helpful = excluded.helpful, comment = excluded.comment, created_at = now()`, [id, body.helpful, body.comment || null]);
    return { status: 204, body: null, entityId: id };
  });

  // ---- approved documents ----
  const DOCUMENT = `SELECT d.id, d.title, d.source, d.audience::text[] AS audience, d.version, d.status, d.retain_until, d.updated_at, d.index_note, s.full_name AS approved_by,
      (d.indexed_version = d.version) AS ready, (SELECT count(*) FROM knowledge_chunks c WHERE c.document_id = d.id AND c.document_version = d.version AND NOT c.flagged) AS passages,
      (SELECT count(*) FROM knowledge_chunks c WHERE c.document_id = d.id AND c.document_version = d.version AND c.flagged) AS flagged
    FROM knowledge_documents d LEFT JOIN staff s ON s.user_id = d.approved_by`;
  const document = z.strictObject({
    title: z.string().trim().min(1).max(200), source: z.string().trim().min(1).max(200), audience: z.array(roles).min(1).transform((a) => [...new Set(a)]),
    body: z.string().trim().min(20, 'Write at least 20 characters').max(80_000), retainUntil: z.iso.date().nullable().optional(),
  });
  const refuseCopy = async (db: Queryable, me: Me, hash: string, except: string | null) => {
    if (await one(db, `SELECT 1 FROM knowledge_documents WHERE hospital_id = $1 AND content_hash = $2 AND status = 'approved' AND id IS DISTINCT FROM $3::uuid`, [me.hospitalId, hash, except])) {
      throw conflict('SAME_DOCUMENT', 'A document with this title and text exists already');
    }
  };

  route('get', '/documents', { action: 'document.list', roles: ['administrator'], query: z.object({ ...pageQuery, status: z.enum(['approved', 'withdrawn']).default('approved') }) },
    async ({ db, me, query }) => paged(await rows(db, `${DOCUMENT} WHERE d.hospital_id = $1 AND d.status = $2 ORDER BY lower(d.title), d.id LIMIT $3 OFFSET $4`, [me.hospitalId, query.status, ...limits(query)]), query));

  route('get', '/documents/:id', { action: 'document.read', roles: ['administrator'], params: idParam }, async ({ db, me, params: { id } }) => {
    const d = await one(db, `${DOCUMENT} WHERE d.id = $1 AND d.hospital_id = $2`, [id, me.hospitalId]);
    if (!d) throw notFound();
    const { body } = (await one(db, 'SELECT body FROM knowledge_documents WHERE id = $1', [id]))!;
    const flaggedPassages = await rows(db, 'SELECT c.heading, c.body AS text FROM knowledge_chunks c WHERE c.document_id = $1 AND c.document_version = $2 AND c.flagged ORDER BY c.position', [id, d.version]);
    return ok({ ...d, body, flaggedPassages }, { entityId: id });
  });

  route('post', '/documents', { action: 'document.approve', roles: ['administrator'], body: document }, async ({ db, me, body: b }) => {
    const hash = contentHash(b.title, b.body);
    await refuseCopy(db, me, hash, null);
    const d = await one(db, `INSERT INTO knowledge_documents (hospital_id, title, source, audience, body, content_hash, retain_until, approved_by)
      VALUES ($1, $2, $3, $4::text[]::user_role[], $5, $6, $7, $8) RETURNING id`, [me.hospitalId, b.title, b.source, b.audience, b.body, hash, b.retainUntil ?? null, me.userId]);
    return created(await one(db, `${DOCUMENT} WHERE d.id = $1`, [d!.id]), { entityId: d!.id, metadata: { audience: b.audience, version: 1 } });
  });

  route('put', '/documents/:id', { action: 'document.change', roles: ['administrator'], params: idParam, body: document }, async ({ db, me, params: { id }, body: b }) => {
    const old = await one(db, `SELECT status, content_hash FROM knowledge_documents WHERE id = $1 AND hospital_id = $2 FOR UPDATE`, [id, me.hospitalId]);
    if (!old) throw notFound();
    if (old.status !== 'approved') throw conflict('INVALID_TRANSITION', 'A withdrawn document cannot be changed');
    const hash = contentHash(b.title, b.body);
    await refuseCopy(db, me, hash, id);
    // A new version hides the old passages at once, until the worker has read the new text.
    const d = await one(db, `UPDATE knowledge_documents SET title = $2, source = $3, audience = $4::text[]::user_role[], body = $5, content_hash = $6, retain_until = $7, approved_by = $8,
      version = version + CASE WHEN content_hash = $6 THEN 0 ELSE 1 END WHERE id = $1 RETURNING version`, [id, b.title, b.source, b.audience, b.body, hash, b.retainUntil ?? null, me.userId]);
    return ok(await one(db, `${DOCUMENT} WHERE d.id = $1`, [id]), { entityId: id, metadata: { audience: b.audience, version: d!.version } });
  });

  route('post', '/documents/:id/withdraw', { action: 'document.withdraw', roles: ['administrator'], params: idParam }, async ({ db, me, params: { id } }) => {
    const d = await one(db, `UPDATE knowledge_documents SET status = 'withdrawn' WHERE id = $1 AND hospital_id = $2 AND status = 'approved' RETURNING id`, [id, me.hospitalId]);
    if (!d) throw notFound();
    await db.query('DELETE FROM knowledge_chunks WHERE document_id = $1', [id]); // passages and vectors are gone, the document stays as proof
    return { status: 204, body: null, entityId: id };
  });

  // ---- controls ----
  const info = (requestId: string) => orNull(ai.call('/v1/info', null, shapes.info, { requestId, timeoutMs: 6000 }));
  route('get', '/ai/status', { action: 'ai.status', roles: ['administrator'] }, async ({ db, me, res }) => {
    const stats = await one(db, `SELECT count(*) AS total, count(*) FILTER (WHERE outcome = 'answered') AS answered, count(*) FILTER (WHERE outcome = 'not_found') AS not_found,
        count(*) FILTER (WHERE outcome = 'refused') AS refused, count(*) FILTER (WHERE outcome = 'sources_only') AS sources_only, count(*) FILTER (WHERE outcome = 'failed') AS failed,
        count(*) FILTER (WHERE outcome = 'cancelled') AS cancelled, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE outcome = 'answered'))::int AS median_ms,
        round(percentile_cont(0.9) WITHIN GROUP (ORDER BY ms) FILTER (WHERE outcome = 'answered'))::int AS p90_ms,
        count(f.run_id) FILTER (WHERE f.helpful) AS helpful, count(f.run_id) FILTER (WHERE NOT f.helpful) AS not_helpful
      FROM ai_runs r LEFT JOIN ai_feedback f ON f.run_id = r.id WHERE r.hospital_id = $1 AND r.created_at > now() - interval '7 days'`, [me.hospitalId]);
    const comments = await rows(db, `SELECT f.run_id AS id, f.comment, f.created_at, r.kind, r.prompt, r.request_id FROM ai_feedback f JOIN ai_runs r ON r.id = f.run_id
      WHERE r.hospital_id = $1 AND NOT f.helpful ORDER BY f.created_at DESC LIMIT 20`, [me.hospitalId]);
    const waiting = (await one(db, `SELECT count(*) AS n FROM knowledge_documents WHERE hospital_id = $1 AND status = 'approved' AND indexed_version < version`, [me.hospitalId]))!.n;
    return ok({ settings: await settings(me.hospitalId), service: await info(res.locals.requestId), stats, comments, documentsWaiting: waiting });
  });

  route('patch', '/ai/settings', {
    action: 'ai.settings', roles: ['administrator'],
    body: z.strictObject({ enabled: z.boolean().optional(), answerPrompt: z.string().max(20).nullable().optional(), summaryPrompt: z.string().max(20).nullable().optional(), dailyTokens: z.number().int().min(0).max(100_000_000).optional() })
      .refine((b) => Object.keys(b).length > 0, 'Send at least one setting'),
  }, async ({ db, me, body, res }) => {
    const wanted = [['answer', body.answerPrompt], ['summary', body.summaryPrompt]].filter(([, v]) => v);
    if (wanted.length) {
      const known = await info(res.locals.requestId);
      if (!known) throw new AppError(503, 'ASSISTANT_UNAVAILABLE', 'The AI service does not answer, so the version cannot be checked');
      if (!wanted.every(([task, v]) => known.prompts.some((p) => p.task === task && p.version === v))) throw new AppError(422, 'UNKNOWN_PROMPT', 'This version does not exist');
    }
    const has = (k: string) => k in body;
    await db.query('INSERT INTO ai_settings (hospital_id) VALUES ($1) ON CONFLICT DO NOTHING', [me.hospitalId]);
    await db.query(`UPDATE ai_settings SET enabled = coalesce($2, enabled), answer_prompt = CASE WHEN $3 THEN $4 ELSE answer_prompt END, summary_prompt = CASE WHEN $5 THEN $6 ELSE summary_prompt END,
      daily_tokens = coalesce($7, daily_tokens), updated_by = $8, updated_at = now() WHERE hospital_id = $1`,
    [me.hospitalId, body.enabled ?? null, has('answerPrompt'), body.answerPrompt ?? null, has('summaryPrompt'), body.summaryPrompt ?? null, body.dailyTokens ?? null, me.userId]);
    return ok(body, { metadata: body });
  });
}

const date = (d: Date, timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(d);

/** Short, neutral facts. No name, number, contact, free-text note or bill of the patient. */
export async function patientFacts(db: Queryable, patientId: string): Promise<string[]> {
  const tz = (await one(db, 'SELECT h.time_zone FROM patients p JOIN hospitals h ON h.id = p.hospital_id WHERE p.id = $1', [patientId]))!.timeZone as string;
  const visits = await rows(db, `SELECT e.started_at, e.status, s.full_name AS doctor, (SELECT string_agg(d.description || ' (' || d.code || CASE WHEN d.is_primary THEN ', main' ELSE '' END || ')', ', ' ORDER BY d.is_primary DESC, d.code)
      FROM diagnoses d WHERE d.encounter_id = e.id) AS diagnoses FROM encounters e JOIN staff s ON s.id = e.provider_id
    WHERE e.patient_id = $1 AND e.status <> 'cancelled' ORDER BY e.started_at DESC, e.id LIMIT 6`, [patientId]);
  const medicines = await rows(db, `SELECT r.created_at, i.medication, i.dose, i.frequency, i.duration_days FROM prescriptions r JOIN prescription_items i ON i.prescription_id = r.id
    WHERE r.patient_id = $1 AND r.status = 'active' ORDER BY r.created_at DESC, i.id LIMIT 10`, [patientId]);
  const results = await rows(db, `SELECT DISTINCT ON (o.test_code) o.test_name, l.* FROM lab_results l JOIN lab_orders o ON o.id = l.lab_order_id
    WHERE l.patient_id = $1 AND NOT EXISTS (SELECT 1 FROM lab_results n WHERE n.corrects_id = l.id) ORDER BY o.test_code, l.resulted_at DESC, l.id LIMIT 10`, [patientId]);
  return [
    ...visits.map((v) => `Visit on ${date(v.startedAt, tz)} with ${v.doctor}, ${v.status === 'open' ? 'still open' : 'completed'}. ${v.diagnoses ? `Diagnoses: ${v.diagnoses}` : 'No diagnosis recorded'}`),
    ...medicines.map((m) => `Active prescription of ${date(m.createdAt, tz)}: ${m.medication}, ${m.dose}, ${m.frequency}, for ${m.durationDays} days`),
    ...results.map((r) => {
      const range = r.referenceLow !== null && r.referenceHigh !== null ? `, range ${r.referenceLow} to ${r.referenceHigh}` : '';
      const place = r.valueNumeric === null || !range ? '' : r.valueNumeric < r.referenceLow ? ', below the range' : r.valueNumeric > r.referenceHigh ? ', above the range' : ', within the range';
      return `Latest ${r.testName} on ${date(r.resultedAt, tz)}: ${r.valueNumeric ?? r.valueText}${r.unit ? ` ${r.unit}` : ''}${range}${place}`;
    }),
  ].map((f) => f.slice(0, 400));
}
