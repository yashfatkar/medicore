// The agent as a state machine. The model only chooses the next step. This file decides what happens.
//
//   working -> needs_input -> working ...        (a person answers)
//   working -> waiting_approval -> done -> undone
//   working -> escalated | refused               (reception, or an emergency number)
//   every open state -> cancelled | expired
//
// After every step the state is saved. When a process stops, another one goes on from the last step.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Me } from '../access.js';
import { AiProblem, shapes, type AiClient } from '../ai/client.js';
import { one, rows, transaction, type Queryable, type Row } from '../db.js';
import { AppError, conflict, Denied, fromDatabase, notFound } from '../errors.js';
import { writeAudit } from '../http.js';
import { asToolProblem, check, helperTools, jsonSchema, mayUse, TOOLS, TOOLSET, ToolProblem, usePrepare, useRead, type Proposal, type Ref, type ToolContext, type WriteTool } from './tools.js';

export const LIMITS = { stepsForEachTurn: 8, steps: 24, messages: 8, leaseSeconds: 240, undoMinutes: 15 };
const OPEN = `('working', 'needs_input', 'waiting_approval')`;
/** The model can only choose one of these reasons. Each has a fixed text on the page, so no text of a model is ever shown. */
const QUESTIONS = ['need_task', 'need_doctor', 'need_date', 'which_appointment', 'no_appointment', 'no_free_time'];

type Event = { type: 'step'; tool: string; ok: boolean };
export interface Work { me: Me; requestId: string; prompt: string | null; signal?: AbortSignal; send?: (e: Event) => void }
interface Entry { tool: string; args: unknown; result: Record<string, unknown> }
interface State { id: string; patientId: string; messages: string[]; history: Entry[]; refs: Record<string, Ref>; steps: number; revision: number }

const letter = { doctor: 'D', appointment: 'A', time: 'T' } as const;
/** Gives a short name to each thing in a result, and keeps the ids here. The same thing always gets the same name. */
function hideIds(refs: Record<string, Ref>, r: Ref): string {
  const id = (x: Ref) => (x.kind === 'doctor' ? x.doctorId : x.kind === 'appointment' ? x.appointmentId : `${x.doctorId} ${x.startsAt}`);
  const known = Object.entries(refs).find(([, x]) => x.kind === r.kind && id(x) === id(r));
  if (known) { refs[known[0]] = r; return known[0]; }
  const name = `${letter[r.kind]}${Object.values(refs).filter((x) => x.kind === r.kind).length + 1}`;
  refs[name] = r;
  return name;
}
function forModel(refs: Record<string, Ref>, out: any): Record<string, unknown> {
  if (out.doctors) return { ok: true, doctors: out.doctors.map((d: any) => ({ ref: hideIds(refs, { kind: 'doctor', ...d }), doctor: d.doctor, department: d.department })) };
  const doctorOf = (x: any) => Object.entries(refs).find(([, r]) => r.kind === 'doctor' && r.doctorId === x.doctorId)?.[0] ?? hideIds(refs, { kind: 'doctor', doctorId: x.doctorId, doctor: x.doctor, department: null });
  if (out.appointments) return { ok: true, appointments: out.appointments.map(({ local, ...a }: any) => ({ ref: hideIds(refs, { kind: 'appointment', ...a }), doctor: a.doctor, doctorRef: doctorOf(a), time: local })) };
  return { ok: true, times: out.times.map(({ local, ...t }: any) => ({ ref: hideIds(refs, { kind: 'time', ...t }), time: local })) };
}
const finder = (refs: Record<string, Ref>) => ((name: string, kind: Ref['kind']) => {
  const r = Object.hasOwn(refs, name) ? refs[name] : undefined;
  if (r?.kind !== kind) throw new ToolProblem('UNKNOWN_REFERENCE', `${name} was not in a result`);
  return r;
}) as Parameters<NonNullable<WriteTool['short']>['resolve']>[1];

const addStep = (db: Queryable, runId: string, kind: 'model' | 'tool' | 'person', name: string, outcome: string, ms = 0) => db.query(
  `INSERT INTO agent_steps (run_id, position, kind, name, outcome, ms) SELECT $1, coalesce(max(position), 0) + 1, $2, $3, $4, $5 FROM agent_steps WHERE run_id = $1`, [runId, kind, name, outcome, Math.round(ms)]);
/** The person's words and all details are needed only while the run is open. */
const FORGET = `messages = '[]', history = '[]', refs = '{}', lock_token = NULL, locked_until = NULL, finished_at = coalesce(finished_at, now())`;

export function createAgent({ pool, ai }: { pool: pg.Pool; ai: AiClient }) {
  const mine = async (db: Queryable, me: Me, id: string, lock = false) => {
    const r = await one(db, `SELECT *, expires_at <= now() AS late FROM agent_runs WHERE id = $1 AND user_id = $2 AND hospital_id = $3 ${lock ? 'FOR UPDATE' : ''}`, [id, me.userId, me.hospitalId]);
    if (!r) throw notFound();
    return r;
  };
  /** A new request replaces an older open one of the same person for the same patient. */
  const insert = async (db: Queryable, me: Me, patientId: string, source: 'web' | 'mcp', messages: string[]) => {
    await db.query(`UPDATE agent_runs SET status = 'cancelled', reason = 'replaced', proposal = NULL, ${FORGET} WHERE user_id = $1 AND patient_id = $2 AND status IN ${OPEN}`, [me.userId, patientId]);
    return (await one(db, `INSERT INTO agent_runs (hospital_id, user_id, patient_id, source, messages, toolset) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [me.hospitalId, me.userId, patientId, source, JSON.stringify(messages), TOOLSET]))!.id as string;
  };

  async function view(db: Queryable, r: Row) {
    const steps = await rows(db, 'SELECT kind, name, outcome, ms, created_at FROM agent_steps WHERE run_id = $1 ORDER BY position', [r.id]);
    const wanted = r.status !== 'needs_input' ? [] : r.reason === 'which_appointment' ? ['appointment'] : r.reason === 'need_doctor' ? ['doctor'] : [];
    const p = r.proposal as Proposal | null, undoUntil = r.finishedAt && new Date(r.finishedAt.getTime() + LIMITS.undoMinutes * 60_000);
    return {
      id: r.id, patientId: r.patientId, source: r.source, status: r.late && ['working', 'needs_input', 'waiting_approval'].includes(r.status) ? 'expired' : r.status, reason: r.reason, revision: r.revision,
      proposal: p && { tool: p.tool, canUndo: p.canUndo, ...p.summary }, messages: r.messages, expiresAt: r.expiresAt, steps,
      choices: Object.entries(r.refs as Record<string, Ref>).filter(([, x]) => wanted.includes(x.kind)).map(([ref, x]) => ({ ref, doctor: x.doctor, department: x.kind === 'doctor' ? x.department : null, startsAt: x.kind === 'doctor' ? null : x.startsAt })),
      undoUntil: r.status === 'done' && p?.canUndo && undoUntil > new Date() ? undoUntil : null,
    };
  }

  /** Works until a person is needed. Only the owner of the lease can save; a cancelled run stops at its next step. */
  async function advance(id: string, w: Work) {
    const { me, requestId } = w, token = randomUUID(), start = performance.now(), used = { in: 0, out: 0, model: null as string | null, prompt: null as string | null };
    const r = await one(pool, `UPDATE agent_runs SET lock_token = $3, locked_until = now() + make_interval(secs => $4)
      WHERE id = $1 AND user_id = $2 AND status = 'working' AND expires_at > now() AND (locked_until IS NULL OR locked_until < now()) RETURNING *`, [id, me.userId, token, LIMITS.leaseSeconds]);
    if (!r) throw conflict('RUN_BUSY', 'The helper is already working on this, or the request has ended');
    const s: State = { id, patientId: r.patientId, messages: r.messages, history: r.history, refs: r.refs, steps: r.steps, revision: r.revision };
    const tools = helperTools(me);
    const specs = tools.map((t) => ({ name: t.name, description: t.description, args: jsonSchema(t.short!.schema) }));

    /** Saves the state and the step together. */
    const save = async (step: { kind: 'model' | 'tool'; name: string; outcome: string; ms?: number } | null, change: { status?: string; reason?: string | null; proposal?: Proposal } = {}) => {
      await transaction(pool, async (c) => {
        const done = change.status === 'escalated' || change.status === 'refused';
        const saved = await c.query(`UPDATE agent_runs SET history = $3, refs = $4, steps = $5, status = $6, reason = $7, proposal = $8, revision = $9,
            locked_until = now() + make_interval(secs => $10), expires_at = CASE WHEN $6 = 'waiting_approval' THEN now() + interval '15 minutes' ELSE now() + interval '30 minutes' END
          WHERE id = $1 AND lock_token = $2`, [id, token, JSON.stringify(s.history), JSON.stringify(s.refs), s.steps, change.status ?? 'working', change.reason ?? null, change.proposal ? JSON.stringify(change.proposal) : null, s.revision, LIMITS.leaseSeconds]);
        if (!saved.rowCount) throw new LeaseLost();
        if (done) await c.query(`UPDATE agent_runs SET ${FORGET} WHERE id = $1`, [id]);
        if (step) await addStep(c, id, step.kind, step.name, step.outcome, step.ms);
      });
    };
    const release = () => pool.query('UPDATE agent_runs SET lock_token = NULL, locked_until = NULL WHERE id = $1 AND lock_token = $2', [id, token]);

    let outcome = 'answered';
    try {
      for (let turn = 1; ; turn++) {
        if (turn > LIMITS.stepsForEachTurn || s.steps >= LIMITS.steps) { await save(null, { status: 'escalated', reason: 'too_many_steps' }); break; }
        const day = (await one(pool, `SELECT to_char(now() AT TIME ZONE time_zone, 'YYYY-MM-DD') AS today FROM hospitals WHERE id = $1`, [me.hospitalId]))!.today;
        const t0 = performance.now();
        const next = await ai.call('/v1/step', { messages: s.messages, today: day, tools: specs, history: s.history.slice(-16), prompt: w.prompt }, shapes.step, { requestId, signal: w.signal });
        const ms = performance.now() - t0;
        s.steps += 1;
        if (next.run) { used.in += next.run.tokensIn; used.out += next.run.tokensOut; used.model = next.run.model; used.prompt = next.run.prompt; }

        if (next.outcome === 'refused') { outcome = 'refused'; await save({ kind: 'model', name: 'check', outcome: 'refused', ms }, { status: 'refused', reason: next.reason }); break; }
        if (next.outcome === 'stop') {
          const ask = QUESTIONS.includes(next.reason ?? '');
          await save({ kind: 'model', name: 'stop', outcome: next.reason ?? 'not_possible', ms }, { status: ask ? 'needs_input' : 'escalated', reason: ask ? next.reason : 'not_possible' });
          break;
        }
        const tool = next.outcome === 'call' ? TOOLS.get(next.tool ?? '') : undefined;
        // A name that is not on this person's list is treated like an unknown one.
        if (!tool?.short || !mayUse(tool, me)) {
          s.history.push({ tool: 'none', args: {}, result: { ok: false, code: 'UNKNOWN_TOOL' } });
          await save({ kind: 'model', name: 'choose', outcome: 'not_valid', ms });
          continue;
        }
        await save({ kind: 'model', name: 'choose', outcome: tool.name, ms }); // checkpoint before the tool

        const t1 = performance.now(), entry = { tool: tool.name, args: next.args };
        const since = s.history.findLastIndex((h) => 'personSpoke' in h.result);
        let proposal: Proposal | undefined, code = 'ok';
        try {
          if (s.history.slice(since + 1).some((h) => JSON.stringify([h.tool, h.args]) === JSON.stringify([entry.tool, entry.args]))) throw new ToolProblem('BAD_ARGUMENTS', 'This was done already. Use the result');
          const args = tool.short.resolve(check(tool.short.schema, next.args), finder(s.refs));
          await transaction(pool, async (db) => {
            const c: ToolContext = { db, me, patientId: s.patientId };
            if (tool.effect === 'read') {
              const refs = structuredClone(s.refs), result = forModel(refs, await useRead(tool, c, args));
              s.refs = refs;
              s.history.push({ ...entry, result });
            } else {
              proposal = await usePrepare(tool, c, args);
              s.history.push({ ...entry, result: { ok: true, waitingForApproval: true } });
              s.revision += 1;
            }
            await writeAudit(db, me, 'agent.tool', 'allowed', requestId, { entityId: id, patientId: s.patientId, metadata: { tool: tool.name, effect: tool.effect } });
          });
        } catch (err) {
          const p = asToolProblem(err);
          if (!p) throw err;
          code = p.code;
          s.history.push({ ...entry, result: { ok: false, code: p.code, message: p.message } });
        }
        w.send?.({ type: 'step', tool: tool.name, ok: code === 'ok' });
        await save({ kind: 'tool', name: tool.name, outcome: code, ms: performance.now() - t1 }, proposal && { status: 'waiting_approval', proposal });
        if (proposal) break;
      }
      await release();
    } catch (err) {
      outcome = w.signal?.aborted ? 'cancelled' : 'failed';
      if (err instanceof LeaseLost) { /* cancelled or replaced by the person: nothing to save */ } else if (err instanceof AiProblem) {
        // Nothing is lost. The run stays "working" and can go on later.
        await pool.query(`UPDATE agent_runs SET reason = $3 WHERE id = $1 AND lock_token = $2`, [id, token, err.code === 'cancelled' ? 'stopped' : 'model_unavailable']);
        await release();
      } else if (err instanceof Denied) {
        await writeAudit(pool, me, 'agent.tool', 'denied', requestId, { entityId: id, patientId: s.patientId }, err.reason);
        await save(null, { status: 'escalated', reason: 'not_allowed' });
      } else { await release().catch(() => {}); throw err; }
    } finally {
      if (used.model) await pool.query(`INSERT INTO ai_runs (hospital_id, user_id, kind, outcome, model, prompt, tokens_in, tokens_out, ms, request_id) VALUES ($1, $2, 'agent', $3, $4, $5, $6, $7, $8, $9)`,
        [me.hospitalId, me.userId, outcome, used.model, used.prompt, used.in, used.out, Math.round(performance.now() - start), requestId]).catch(() => {});
    }
    return view(pool, await mine(pool, me, id));
  }

  return {
    advance,
    get: async (db: Queryable, me: Me, id: string) => view(db, await mine(db, me, id)),
    /** The latest run for this patient, so a reloaded page can go on. */
    async latest(db: Queryable, me: Me, patientId: string) {
      const r = await one(db, `SELECT *, expires_at <= now() AS late FROM agent_runs WHERE user_id = $1 AND patient_id = $2 AND created_at > now() - interval '1 day' ORDER BY created_at DESC LIMIT 1`, [me.userId, patientId]);
      return r ? view(db, r) : null;
    },
    create: (db: Queryable, me: Me, patientId: string, text: string) => insert(db, me, patientId, 'web', [text]),
    /** From an MCP client: only the proposal is saved. The same person has to approve it in MediCore. */
    async propose(db: Queryable, me: Me, patientId: string, proposal: Proposal) {
      const id = await insert(db, me, patientId, 'mcp', []);
      await db.query(`UPDATE agent_runs SET status = 'waiting_approval', proposal = $2, revision = 1, expires_at = now() + interval '15 minutes' WHERE id = $1`, [id, JSON.stringify(proposal)]);
      await addStep(db, id, 'tool', proposal.tool, 'ok');
      return id;
    },
    /** The person answers, or asks for something else instead of approving. Without text, a stopped run goes on. */
    reply: (me: Me, id: string, text?: string) => transaction(pool, async (db) => {
      const r = await mine(db, me, id, true);
      if (r.late) throw conflict('RUN_EXPIRED', 'This request is too old. Please start again');
      if (r.lockedUntil && r.lockedUntil > new Date()) throw conflict('RUN_BUSY', 'The helper is already working on this');
      if (text === undefined) {
        if (r.status !== 'working') throw conflict('INVALID_TRANSITION', 'The helper waits for you');
        return r.patientId as string;
      }
      if (!['working', 'needs_input', 'waiting_approval'].includes(r.status)) throw conflict('INVALID_TRANSITION', 'This request has ended');
      if (r.source === 'mcp') throw conflict('INVALID_TRANSITION', 'This proposal came from another program. Approve it, or start a new request here');
      if (r.messages.length >= LIMITS.messages) throw conflict('TOO_MANY_MESSAGES', 'Please start again, or ask at reception');
      const history = [...r.history as Entry[]];
      if (r.status === 'waiting_approval') history[history.length - 1] = { ...history.at(-1)!, result: { ok: false, code: 'DECLINED', message: 'The person wants something else' } };
      history.push({ tool: 'none', args: {}, result: { personSpoke: true } });
      await db.query(`UPDATE agent_runs SET status = 'working', reason = NULL, proposal = NULL, messages = $2, history = $3, expires_at = now() + interval '30 minutes' WHERE id = $1`,
        [id, JSON.stringify([...r.messages, text]), JSON.stringify(history)]);
      await addStep(db, id, 'person', r.status === 'waiting_approval' ? 'declined' : 'answered', 'ok');
      return r.patientId as string;
    }),

    /**
     * The only way from a proposal to a real change. The change, the approval and the audit entries are saved
     * together or not at all, so repeating the request can never do it twice.
     */
    async approve(db: pg.PoolClient, me: Me, id: string, revision: number, requestId: string) {
      const r = await mine(db, me, id, true); // a second click waits here
      if (revision !== r.revision) throw conflict('PROPOSAL_CHANGED', 'The proposal has changed. Please look at it again');
      const about = { entityId: id, patientId: r.patientId as string };
      if (r.status === 'done') return { run: await view(db, r), about: { ...about, metadata: { replay: true } } };
      if (r.status !== 'waiting_approval') throw conflict('INVALID_TRANSITION', 'There is nothing to approve');
      if (r.late) throw conflict('RUN_EXPIRED', 'This proposal is too old. Please start again');
      const p = r.proposal as Proposal, tool = TOOLS.get(p.tool);
      if (tool?.effect !== 'write' || !mayUse(tool, me) || r.toolset !== TOOLSET) throw conflict('PROPOSAL_CHANGED', 'This proposal is no longer valid. Please start again');
      await db.query('SAVEPOINT action');
      try {
        const done = await tool.execute({ db, me, patientId: r.patientId }, tool.plan.parse(p.plan));
        await db.query('RELEASE SAVEPOINT action');
        await writeAudit(db, me, tool.audit, 'allowed', requestId, { ...done, metadata: { ...done.metadata, agentRun: id } });
        await db.query(`UPDATE agent_runs SET status = 'done', approved_by = $2, approved_at = now(), result = $3, reason = NULL, ${FORGET} WHERE id = $1`, [id, me.userId, JSON.stringify({ id: done.entityId })]);
        await addStep(db, id, 'person', 'approved', 'ok');
        return { run: await view(db, await mine(db, me, id)), about: { ...about, metadata: { tool: p.tool, source: r.source, revision, plan: p.plan } } };
      } catch (raw) {
        const err = fromDatabase(raw);
        if (!(err instanceof AppError) || err instanceof Denied) throw err;
        if (err.status >= 500) throw raw; // the transaction may try again
        // The world has changed since the proposal. Nothing was saved; the person can go on from here.
        await db.query('ROLLBACK TO SAVEPOINT action');
        const history = (r.history as Entry[]).map((h, n, all) => (n === all.length - 1 ? { ...h, result: { ok: false, code: err.code } } : h));
        await db.query(`UPDATE agent_runs SET status = 'needs_input', reason = $2, proposal = NULL, history = $3, expires_at = now() + interval '30 minutes' WHERE id = $1`, [id, err.code, JSON.stringify(history)]);
        await addStep(db, id, 'tool', p.tool, err.code);
        return { run: await view(db, await mine(db, me, id)), about: { ...about, metadata: { tool: p.tool, failed: err.code } } };
      }
    },

    async undo(db: pg.PoolClient, me: Me, id: string, requestId: string) {
      const r = await mine(db, me, id, true), p = r.proposal as Proposal | null, tool = p && TOOLS.get(p.tool);
      const about = { entityId: id, patientId: r.patientId as string };
      if (r.status === 'undone') return { run: await view(db, r), about: { ...about, metadata: { replay: true } } };
      if (r.status !== 'done' || tool?.effect !== 'write' || !tool.undo) throw conflict('CANNOT_UNDO', 'This cannot be undone');
      if (r.finishedAt.getTime() < Date.now() - LIMITS.undoMinutes * 60_000) throw conflict('CANNOT_UNDO', 'It is too late to undo this here. Use the normal pages');
      const done = await tool.undo({ db, me, patientId: r.patientId }, tool.plan.parse(p!.plan), r.result.id);
      await writeAudit(db, me, `${tool.audit}_undo`, 'allowed', requestId, { ...done, metadata: { ...done.metadata, agentRun: id } });
      await db.query(`UPDATE agent_runs SET status = 'undone' WHERE id = $1`, [id]);
      await addStep(db, id, 'person', 'undone', 'ok');
      return { run: await view(db, await mine(db, me, id)), about };
    },

    async cancel(db: Queryable, me: Me, id: string) {
      const r = await mine(db, me, id, true);
      if (r.status === 'cancelled') return r.patientId as string;
      if (!['working', 'needs_input', 'waiting_approval'].includes(r.status)) throw conflict('INVALID_TRANSITION', 'This request has ended');
      await db.query(`UPDATE agent_runs SET status = 'cancelled', reason = NULL, proposal = NULL, ${FORGET} WHERE id = $1`, [id]);
      await addStep(db, id, 'person', 'cancelled', 'ok');
      return r.patientId as string;
    },
  };
}
export type Agent = ReturnType<typeof createAgent>;
class LeaseLost extends Error {}

/** Worker job: closes requests that nobody answered, and removes their text. */
export const expireRuns = async (pool: pg.Pool): Promise<number> => (await pool.query(
  `UPDATE agent_runs SET status = 'expired', proposal = NULL, ${FORGET} WHERE status IN ${OPEN} AND expires_at <= now() AND (locked_until IS NULL OR locked_until < now())`)).rowCount ?? 0;
