import { z } from 'zod';
import type { Me } from '../access.js';
import { requirePatientAccess } from '../access.js';
import type { Gate } from '../ai/gate.js';
import { transaction } from '../db.js';
import { AppError } from '../errors.js';
import { idParam, ok, type Route, type Stream } from '../http.js';
import type pg from 'pg';
import type { Agent } from './run.js';

const text = z.string().trim().min(2).max(300);
/** Patients always work for themselves. Reception has to say for whom. */
export function patientOf(me: Me, given?: string): string {
  const id = given ?? me.patientId;
  if (!id) throw new AppError(400, 'VALIDATION_ERROR', 'Some values are missing or invalid', [{ field: 'patientId', problem: 'Say for which patient' }]);
  return id;
}
const ROLES = ['patient' as const, 'receptionist' as const];

export function agentRoutes(route: Route, stream: Stream, { pool, gate, agent }: { pool: pg.Pool; gate: Gate; agent: Agent }) {
  stream('/agent/runs', { action: 'agent.start', roles: ROLES, body: z.strictObject({ request: text, patientId: z.uuid().optional() }) },
    async ({ me, body, begin, send, signal, requestId }) => {
      await gate.requireAgentOn(me);
      const s = await gate.requireAi(me), patientId = patientOf(me, body.patientId);
      await requirePatientAccess(pool, me, patientId, 'scheduling');
      const id = await transaction(pool, (db) => agent.create(db, me, patientId, body.request));
      await begin({ entityId: id, patientId });
      send({ type: 'started', id });
      send({ type: 'run', run: await agent.advance(id, { me, requestId, prompt: s.agentPrompt, signal, send }) });
    });

  stream('/agent/runs/:id/continue', { action: 'agent.continue', roles: ROLES, params: idParam, body: z.strictObject({ text: text.optional() }) },
    async ({ me, params: { id }, body, begin, send, signal, requestId }) => {
      await gate.requireAgentOn(me);
      const s = await gate.requireAi(me);
      const patientId = await agent.reply(me, id, body.text);
      await begin({ entityId: id, patientId });
      send({ type: 'run', run: await agent.advance(id, { me, requestId, prompt: s.agentPrompt, signal, send }) });
    });

  route('get', '/agent/runs/latest', { action: 'agent.read', roles: ROLES, query: z.object({ patientId: z.uuid().optional() }) }, async ({ db, me, query }) => {
    const patientId = patientOf(me, query.patientId);
    await requirePatientAccess(db, me, patientId, 'scheduling');
    return ok(await agent.latest(db, me, patientId), { patientId });
  });
  route('get', '/agent/runs/:id', { action: 'agent.read', roles: ROLES, params: idParam }, async ({ db, me, params: { id } }) => {
    const r = await agent.get(db, me, id);
    return ok(r, { entityId: id, patientId: r.patientId });
  });
  route('post', '/agent/runs/:id/approve', { action: 'agent.approve', roles: ROLES, params: idParam, body: z.strictObject({ revision: z.number().int().min(1) }) },
    async ({ db, me, params: { id }, body, res }) => {
      await gate.requireAgentOn(me);
      const { run, about } = await agent.approve(db, me, id, body.revision, res.locals.requestId);
      return ok(run, about);
    });
  route('post', '/agent/runs/:id/undo', { action: 'agent.undo', roles: ROLES, params: idParam }, async ({ db, me, params: { id }, res }) => {
    const { run, about } = await agent.undo(db, me, id, res.locals.requestId);
    return ok(run, about);
  });
  route('post', '/agent/runs/:id/cancel', { action: 'agent.cancel', roles: ROLES, params: idParam }, async ({ db, me, params: { id } }) =>
    ({ status: 204, body: null, entityId: id, patientId: await agent.cancel(db, me, id) }));
}
