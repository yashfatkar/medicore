// Sharing records with the partner hospital, and watching messages.
import type { Logger } from 'pino';
import { z } from 'zod';
import { activeConsent, requirePatientAccess, type Me } from '../access.js';
import { one, rows, type Queryable } from '../db.js';
import { AppError, conflict, Denied, notFound } from '../errors.js';
import { fetchOutside } from '../exchange.js';
import { created, idParam, limits, ok, paged, pageQuery, type Route } from '../http.js';
import type { PartnerSettings } from '../partner.js';

const EXCHANGE = `SELECT x.id, x.status, x.reason, x.note, x.sent_counts, x.created_at, x.finished_at, coalesce(s.full_name, 'MediCore') AS requested_by
  FROM record_exchanges x LEFT JOIN staff s ON s.user_id = x.requested_by`;

export function exchangeRoutes(route: Route, partner: PartnerSettings | undefined, logger: Logger) {
  const on = () => {
    if (!partner) throw new AppError(503, 'EXCHANGE_OFF', 'Exchange with other hospitals is switched off');
    return partner;
  };
  async function requireSharing(db: Queryable, me: Me, patientId: string) {
    await requirePatientAccess(db, me, patientId, 'clinical');
    if (!(await one(db, `SELECT ${activeConsent('$1::uuid', 'data_sharing')} AS yes`, [patientId]))!.yes) {
      throw new Denied(403, 'SHARING_CONSENT_REQUIRED', 'The patient has not agreed to share records with other hospitals', 'no_sharing_consent', { patientId });
    }
  }

  route('post', '/patients/:id/exchanges', {
    action: 'exchange.request', roles: ['doctor'], params: idParam, idempotent: true,
    body: z.strictObject({ reason: z.string().trim().min(3).max(300) }),
  }, async ({ db, me, params: { id }, body }) => {
    on();
    await requireSharing(db, me, id);
    if (await one(db, `SELECT 1 FROM record_exchanges WHERE patient_id = $1 AND status IN ('queued', 'sending')`, [id])) {
      throw conflict('ALREADY_WAITING', 'These records are already being sent');
    }
    const x = await one(db, 'INSERT INTO record_exchanges (hospital_id, patient_id, requested_by, reason) VALUES ($1, $2, $3, $4) RETURNING id',
      [me.hospitalId, id, me.userId, body.reason]);
    return created(await one(db, `${EXCHANGE} WHERE x.id = $1`, [x!.id]), { entityId: x!.id, patientId: id });
  });

  route('get', '/patients/:id/exchanges', { action: 'exchange.list', roles: ['patient', 'doctor', 'nurse'], params: idParam, query: z.object(pageQuery) },
    async ({ db, me, params: { id }, query }) => {
      await requirePatientAccess(db, me, id, 'clinical');
      return paged(await rows(db, `${EXCHANGE} WHERE x.patient_id = $1 ORDER BY x.created_at DESC, x.id LIMIT $2 OFFSET $3`, [id, ...limits(query)]), query, { patientId: id });
    });

  let running = 0; // a slow partner must not use up the database connections
  route('get', '/patients/:id/outside-results', { action: 'exchange.read_outside', roles: ['doctor', 'nurse'], params: idParam },
    async ({ db, me, params: { id }, res }) => {
      const settings = on();
      await requireSharing(db, me, id);
      if (running >= 3) throw new AppError(503, 'EXCHANGE_BUSY', 'Other requests are running. Try again in a moment');
      const p = (await one(db, 'SELECT p.mrn, h.code FROM patients p JOIN hospitals h ON h.id = p.hospital_id WHERE p.id = $1', [id]))!;
      running++;
      try {
        const data = await fetchOutside(settings, p.code, p.mrn);
        return ok(data, { patientId: id, metadata: { results: data.results.length, leftOut: data.leftOut } });
      } catch (err) {
        logger.warn({ requestId: res.locals.requestId, err }, 'partner hospital failed');
        throw new AppError(503, 'PARTNER_UNAVAILABLE', 'The other hospital does not answer right now. Try again later');
      } finally { running--; }
    });

  // ---- messages: for the administrator, without names, addresses or text ----
  route('get', '/messages', {
    action: 'message.list', roles: ['administrator'],
    query: z.object({ ...pageQuery, status: z.enum(['queued', 'sending', 'sent', 'delivered', 'failed', 'skipped']).optional() }),
  }, async ({ db, me, query }) => {
    const reply = paged(await rows(db, `SELECT id, kind, channel, status, attempts, note, created_at, next_attempt_at, finished_at FROM messages
      WHERE hospital_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC, id LIMIT $3 OFFSET $4`, [me.hospitalId, query.status ?? null, ...limits(query)]), query);
    const waiting = await one(db, `SELECT count(*) AS count, min(created_at) AS oldest FROM messages WHERE hospital_id = $1 AND status IN ('queued', 'sending')`, [me.hospitalId]);
    return { ...reply, body: { ...(reply.body as object), waiting } };
  });

  route('post', '/messages/:id/retry', { action: 'message.retry', roles: ['administrator'], params: idParam }, async ({ db, me, params: { id } }) => {
    const m = await one(db, `UPDATE messages SET status = 'queued', attempts = 0, next_attempt_at = now(), finished_at = NULL, note = NULL
      WHERE id = $1 AND hospital_id = $2 AND status = 'failed' RETURNING id, status, patient_id`, [id, me.hospitalId]);
    if (!m) {
      if (await one(db, 'SELECT 1 FROM messages WHERE id = $1 AND hospital_id = $2', [id, me.hospitalId])) throw conflict('INVALID_TRANSITION', 'Only a failed message can be sent again');
      throw notFound();
    }
    return ok({ id: m.id, status: m.status }, { entityId: id, patientId: m.patientId });
  });
}
