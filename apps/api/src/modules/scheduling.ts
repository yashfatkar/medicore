// Free slots, leave and the waiting list.
import type pg from 'pg';
import { z } from 'zod';
import { requirePatientAccess, type Me } from '../access.js';
import { one, rows, type Queryable } from '../db.js';
import { AppError, conflict, notFound } from '../errors.js';
import { created, idParam, limits, ok, paged, pageQuery, type Reply, type Route } from '../http.js';
import { notify } from '../messages.js';
import { freeSlots, lockDoctor, withdrawOffer } from '../scheduling.js';

const when = z.iso.datetime({ offset: true });
const ENTRY = `SELECT w.id, w.patient_id, p.full_name AS patient_name, w.provider_id, s.full_name AS provider_name, w.from_date, w.to_date,
    w.status, w.offer_expires_at, w.appointment_id, a.starts_at, a.ends_at, w.created_at
  FROM waitlist_entries w JOIN patients p ON p.id = w.patient_id JOIN staff s ON s.id = w.provider_id
    LEFT JOIN appointments a ON a.id = w.appointment_id`;

export async function joinWaitlist(db: pg.PoolClient, me: Me, body: { patientId: string; providerId: string; fromDate: string; toDate: string }): Promise<Reply> {
  await requirePatientAccess(db, me, body.patientId, 'scheduling');
  if (!(await lockDoctor(db, me.hospitalId, body.providerId, 'booking'))?.bookable) {
    throw new AppError(422, 'NOT_A_DOCTOR', 'Choose an active doctor of this hospital');
  }
  const w = await one(db, `INSERT INTO waitlist_entries (hospital_id, patient_id, provider_id, from_date, to_date)
    VALUES ($1, $2, $3, $4, $5) RETURNING id`, [me.hospitalId, body.patientId, body.providerId, body.fromDate, body.toDate]);
  return created(await one(db, `${ENTRY} WHERE w.id = $1`, [w!.id]), { entityId: w!.id, patientId: body.patientId });
}

async function lockEntry(db: Queryable, me: Me, id: string) {
  const w = await one(db, 'SELECT *, offer_expires_at <= now() AS late FROM waitlist_entries WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
  if (!w) throw notFound();
  await requirePatientAccess(db, me, w.patientId, 'scheduling');
  return w as { id: string; patientId: string; appointmentId: string; status: string; late: boolean };
}

export async function leaveWaitlist(db: pg.PoolClient, me: Me, id: string): Promise<Reply> {
  const w = await lockEntry(db, me, id);
  if (w.status === 'offered') await withdrawOffer(db, w, 'cancelled');
  else if (w.status === 'waiting') await db.query(`UPDATE waitlist_entries SET status = 'cancelled' WHERE id = $1`, [id]);
  else throw conflict('INVALID_TRANSITION', `This entry is already ${w.status}`);
  return { status: 204, body: null, entityId: id, patientId: w.patientId };
}

export function schedulingRoutes(route: Route) {
  route('get', '/providers/:id/availability', {
    action: 'availability.read', roles: 'any', params: idParam,
    query: z.object({ from: z.iso.date(), days: z.coerce.number().int().min(1).max(14).default(7) }),
  }, async ({ db, me, params: { id }, query }) => ok(await freeSlots(db, me.hospitalId, id, query.from, query.days), { entityId: id }));

  // ---- leave ----
  route('get', '/providers/:id/time-off', { action: 'time_off.list', roles: ['administrator', 'receptionist'], params: idParam, query: z.object(pageQuery) },
    async ({ db, me, params: { id }, query }) => paged((await rows(db, `SELECT id, starts_at, ends_at, reason FROM provider_time_off
        WHERE provider_id = $1 AND hospital_id = $2 AND ends_at > now() ORDER BY starts_at, id LIMIT $3 OFFSET $4`, [id, me.hospitalId, ...limits(query)]))
      // The reason can be private, so reception sees only the dates.
      .map(({ reason, ...o }) => (me.roles.includes('administrator') ? { ...o, reason } : o)), query, { entityId: id }));

  route('post', '/providers/:id/time-off', {
    action: 'time_off.create', roles: ['administrator'], params: idParam,
    body: z.strictObject({ startsAt: when, endsAt: when, reason: z.string().trim().max(200).optional() })
      .refine((b) => new Date(b.endsAt) > new Date(b.startsAt), { path: ['endsAt'], message: 'End must be after start' })
      .refine((b) => new Date(b.endsAt) > new Date(), { path: ['endsAt'], message: 'Must be in the future' }),
  }, async ({ db, me, params: { id }, body }) => {
    if (!await lockDoctor(db, me.hospitalId, id, 'change')) throw notFound();
    const busy = await rows(db, `SELECT id, starts_at, status FROM appointments WHERE provider_id = $1 AND starts_at < $3 AND ends_at > $2
      AND status IN ('held', 'booked', 'checked_in', 'in_progress') ORDER BY starts_at LIMIT 50`, [id, body.startsAt, body.endsAt]);
    if (busy.length) throw new AppError(409, 'HAS_APPOINTMENTS', 'Move or cancel these appointments first', busy);
    const o = await one(db, `INSERT INTO provider_time_off (hospital_id, provider_id, starts_at, ends_at, reason)
      VALUES ($1, $2, $3, $4, $5) RETURNING id, starts_at, ends_at, reason`, [me.hospitalId, id, body.startsAt, body.endsAt, body.reason ?? null]);
    return created(o, { entityId: o!.id });
  });

  route('delete', '/time-off/:id', { action: 'time_off.delete', roles: ['administrator'], params: idParam },
    async ({ db, me, params: { id } }) => {
      if (!await one(db, 'DELETE FROM provider_time_off WHERE id = $1 AND hospital_id = $2 RETURNING id', [id, me.hospitalId])) throw notFound();
      return { status: 204, body: null, entityId: id };
    });

  // ---- waiting list ----
  route('post', '/waitlist', {
    action: 'waitlist.join', roles: ['patient', 'receptionist'],
    body: z.strictObject({ patientId: z.uuid(), providerId: z.uuid(), fromDate: z.iso.date(), toDate: z.iso.date() })
      .refine((b) => b.toDate >= b.fromDate, { path: ['toDate'], message: 'Must not be before fromDate' })
      .refine((b) => b.toDate >= new Date().toISOString().slice(0, 10), { path: ['toDate'], message: 'Must not be in the past' }),
  }, ({ db, me, body }) => joinWaitlist(db, me, body));

  route('get', '/waitlist', {
    action: 'waitlist.list', roles: ['patient', 'receptionist'],
    query: z.object({ ...pageQuery, status: z.enum(['waiting', 'offered', 'booked', 'cancelled']).optional() }),
  }, async ({ db, me, query }) => paged(await rows(db, `${ENTRY} WHERE w.hospital_id = $1 AND ($2::boolean OR w.patient_id = $3)
      AND ($4::waitlist_status IS NULL OR w.status = $4) ORDER BY w.created_at, w.id LIMIT $5 OFFSET $6`,
  [me.hospitalId, me.roles.includes('receptionist'), me.patientId, query.status ?? null, ...limits(query)]), query));

  route('post', '/waitlist/:id/accept', { action: 'waitlist.accept', roles: ['patient', 'receptionist'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const w = await lockEntry(db, me, id);
      if (w.status !== 'offered') throw conflict('NO_OFFER', 'There is no open offer');
      if (w.late) throw conflict('OFFER_EXPIRED', 'This offer has expired');
      await db.query(`UPDATE appointments SET status = 'booked', created_by = $2 WHERE id = $1`, [w.appointmentId, me.userId]);
      await db.query(`UPDATE waitlist_entries SET status = 'booked', offer_expires_at = NULL WHERE id = $1`, [id]);
      await notify(db, 'booked', w.appointmentId);
      return ok(await one(db, `${ENTRY} WHERE w.id = $1`, [id]), { entityId: id, patientId: w.patientId });
    });

  route('post', '/waitlist/:id/decline', { action: 'waitlist.decline', roles: ['patient', 'receptionist'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const w = await lockEntry(db, me, id);
      if (w.status !== 'offered') throw conflict('NO_OFFER', 'There is no open offer');
      await withdrawOffer(db, w, 'waiting'); // keeps the place in the queue for another slot
      return ok(await one(db, `${ENTRY} WHERE w.id = $1`, [id]), { entityId: id, patientId: w.patientId });
    });

  route('delete', '/waitlist/:id', { action: 'waitlist.leave', roles: ['patient', 'receptionist'], params: idParam },
    ({ db, me, params: { id } }) => leaveWaitlist(db, me, id));
}
