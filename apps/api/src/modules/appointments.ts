import type pg from 'pg';
import { z } from 'zod';
import { requirePatientAccess, type Me, type Role } from '../access.js';
import { one, rows } from '../db.js';
import { conflict, Denied, notFound } from '../errors.js';
import { created, idParam, limits, ok, paged, pageQuery, type Reply, type Route } from '../http.js';
import { notify } from '../messages.js';
import { offerSlot, requireBookable, type FreedSlot } from '../scheduling.js';

const VIEW = `SELECT a.id, a.patient_id, p.full_name AS patient_name, a.provider_id, s.full_name AS provider_name,
    a.starts_at, a.ends_at, a.status, a.reason
  FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN staff s ON s.id = a.provider_id`;
const when = z.iso.datetime({ offset: true });
const STATUS = ['held', 'booked', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show'] as const;

// Allowed manual moves. Starting and finishing a visit happens through encounters.
const MOVES: Record<'checked_in' | 'cancelled' | 'no_show', { from: string[]; roles: Role[] }> = {
  checked_in: { from: ['booked'], roles: ['receptionist', 'nurse'] },
  cancelled: { from: ['booked', 'checked_in'], roles: ['receptionist', 'patient'] },
  no_show: { from: ['booked'], roles: ['receptionist'] },
};

const times = <S extends z.ZodRawShape>(more: S) => z.strictObject({ ...more, startsAt: when, endsAt: when })
  .superRefine((value, ctx) => {
    const b = value as unknown as { startsAt: string; endsAt: string };
    const minutes = (Date.parse(b.endsAt) - Date.parse(b.startsAt)) / 60_000;
    if (new Date(b.startsAt) <= new Date()) ctx.addIssue({ code: 'custom', path: ['startsAt'], message: 'Must be in the future' });
    if (!(minutes >= 5 && minutes <= 240)) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'An appointment lasts 5 minutes to 4 hours' });
  });

// The three changes. The pages, the agent and MCP all use these, so the same rules hold everywhere.
type Period = { startsAt: string; endsAt: string };
export async function bookAppointment(db: pg.PoolClient, me: Me, body: Period & { patientId: string; providerId: string; reason?: string }): Promise<Reply> {
  await requirePatientAccess(db, me, body.patientId, 'scheduling');
  await requireBookable(db, me.hospitalId, body.providerId, body.startsAt, body.endsAt, body.patientId);
  // The database refuses an overlap; see docs/database.md.
  const a = await one(db, `INSERT INTO appointments (hospital_id, patient_id, provider_id, starts_at, ends_at, reason, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
  [me.hospitalId, body.patientId, body.providerId, body.startsAt, body.endsAt, body.reason ?? null, me.userId]);
  await notify(db, 'booked', a!.id);
  return created(await one(db, `${VIEW} WHERE a.id = $1`, [a!.id]), { entityId: a!.id, patientId: body.patientId });
}

export async function changeAppointment(db: pg.PoolClient, me: Me, id: string, status: keyof typeof MOVES, allowEarlyCheckIn = false): Promise<Reply> {
  const a = await one(db, `SELECT a.*, (a.starts_at AT TIME ZONE h.time_zone)::date <= (now() AT TIME ZONE h.time_zone)::date AS day_reached
    FROM appointments a JOIN hospitals h ON h.id = a.hospital_id WHERE a.id = $1 AND a.hospital_id = $2 FOR UPDATE OF a`, [id, me.hospitalId]);
  if (!a) throw notFound();
  await requirePatientAccess(db, me, a.patientId, 'scheduling');
  const move = MOVES[status];
  if (!move.roles.some((r) => me.roles.includes(r))) {
    throw new Denied(403, 'FORBIDDEN', 'Your role does not allow this action', 'role_not_allowed', { entityId: id, patientId: a.patientId });
  }
  if (!move.from.includes(a.status)) throw conflict('INVALID_TRANSITION', `Cannot change from ${a.status} to ${status}`);
  if (status === 'checked_in' && !a.dayReached && !allowEarlyCheckIn) {
    throw conflict('TOO_EARLY', 'Check-in opens on the day of the appointment');
  }
  if (status === 'no_show' && a.startsAt > new Date()) throw conflict('TOO_EARLY', 'The appointment has not started yet');
  await db.query('UPDATE appointments SET status = $2 WHERE id = $1', [id, status]);
  if (status === 'cancelled') {
    await notify(db, 'cancelled', id);
    await offerSlot(db, a as unknown as FreedSlot);
  }
  return ok(await one(db, `${VIEW} WHERE a.id = $1`, [id]),
    { entityId: id, patientId: a.patientId, metadata: { from: a.status, to: status } });
}

export async function moveAppointment(db: pg.PoolClient, me: Me, id: string, body: Period): Promise<Reply> {
  const a = await one(db, 'SELECT * FROM appointments WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
  if (!a) throw notFound();
  await requirePatientAccess(db, me, a.patientId, 'scheduling');
  if (a.status !== 'booked') throw conflict('INVALID_TRANSITION', `Cannot move a ${a.status} appointment`);
  await requireBookable(db, me.hospitalId, a.providerId, body.startsAt, body.endsAt, a.patientId);
  await db.query('UPDATE appointments SET starts_at = $2, ends_at = $3 WHERE id = $1', [id, body.startsAt, body.endsAt]);
  await notify(db, 'moved', id);
  await offerSlot(db, a as unknown as FreedSlot); // the old time is free now
  return ok(await one(db, `${VIEW} WHERE a.id = $1`, [id]),
    { entityId: id, patientId: a.patientId, metadata: { from: a.startsAt, to: body.startsAt } });
}

export function appointmentRoutes(route: Route, allowEarlyCheckIn = false) {
  route('post', '/appointments', {
    action: 'appointment.create', roles: ['receptionist', 'patient'], idempotent: true,
    body: times({ patientId: z.uuid(), providerId: z.uuid(), reason: z.string().trim().max(500).optional() }),
  }, ({ db, me, body }) => bookAppointment(db, me, body));

  route('get', '/appointments', {
    action: 'appointment.list', roles: ['patient', 'receptionist', 'doctor', 'nurse'],
    query: z.object({ ...pageQuery, from: when.optional(), to: when.optional(), providerId: z.uuid().optional(), patientId: z.uuid().optional(), status: z.enum(STATUS).optional() }),
  }, async ({ db, me, query }) => {
    const is = (r: Role) => me.roles.includes(r);
    return paged(await rows(db, `${VIEW} WHERE a.hospital_id = $1
        AND ($2::boolean OR a.patient_id = $3 OR (a.status <> 'held' AND (a.provider_id = $4 OR s.department_id = $5)))
        AND ($6::timestamptz IS NULL OR a.starts_at >= $6) AND ($7::timestamptz IS NULL OR a.starts_at < $7)
        AND ($8::uuid IS NULL OR a.provider_id = $8) AND ($9::appointment_status IS NULL OR a.status = $9)
        AND ($10::uuid IS NULL OR a.patient_id = $10)
      ORDER BY a.starts_at, a.id LIMIT $11 OFFSET $12`,
    [me.hospitalId, is('receptionist'), is('patient') ? me.patientId : null, is('doctor') ? me.staffId : null,
      is('nurse') ? me.departmentId : null, query.from ?? null, query.to ?? null, query.providerId ?? null, query.status ?? null,
      query.patientId ?? null, ...limits(query)]), query);
  });

  route('get', '/appointments/:id', { action: 'appointment.read', roles: ['patient', 'receptionist', 'doctor', 'nurse'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const a = await one(db, `${VIEW} WHERE a.id = $1 AND a.hospital_id = $2`, [id, me.hospitalId]);
      if (!a) throw notFound();
      await requirePatientAccess(db, me, a.patientId, 'scheduling');
      return ok(a, { entityId: id, patientId: a.patientId });
    });

  route('post', '/appointments/:id/status', {
    action: 'appointment.status', roles: ['patient', 'receptionist', 'nurse'], params: idParam,
    body: z.strictObject({ status: z.enum(['checked_in', 'cancelled', 'no_show']) }),
  }, ({ db, me, params: { id }, body: { status } }) => changeAppointment(db, me, id, status, allowEarlyCheckIn));

  route('post', '/appointments/:id/reschedule', {
    action: 'appointment.reschedule', roles: ['patient', 'receptionist'], params: idParam, body: times({}),
  }, ({ db, me, params: { id }, body }) => moveAppointment(db, me, id, body));
}
