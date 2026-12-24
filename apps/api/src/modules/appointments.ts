import { z } from 'zod';
import { requirePatientAccess, type Role } from '../access.js';
import { one, rows } from '../db.js';
import { AppError, conflict, Denied, notFound } from '../errors.js';
import { created, idParam, limits, ok, paged, pageQuery, type Route } from '../http.js';

const VIEW = `SELECT a.id, a.patient_id, p.full_name AS patient_name, a.provider_id, s.full_name AS provider_name,
    a.starts_at, a.ends_at, a.status, a.reason
  FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN staff s ON s.id = a.provider_id`;
const when = z.iso.datetime({ offset: true });
const STATUS = ['booked', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show'] as const;

// Allowed manual moves. Starting and finishing a visit happens through encounters.
const MOVES: Record<'checked_in' | 'cancelled' | 'no_show', { from: string[]; roles: Role[] }> = {
  checked_in: { from: ['booked'], roles: ['receptionist', 'nurse'] },
  cancelled: { from: ['booked', 'checked_in'], roles: ['receptionist', 'patient'] },
  no_show: { from: ['booked'], roles: ['receptionist'] },
};

export function appointmentRoutes(route: Route) {
  route('post', '/appointments', {
    action: 'appointment.create', roles: ['receptionist', 'patient'], idempotent: true,
    body: z.strictObject({ patientId: z.uuid(), providerId: z.uuid(), startsAt: when, endsAt: when, reason: z.string().trim().max(500).optional() })
      .refine((b) => new Date(b.startsAt) > new Date(), { path: ['startsAt'], message: 'Must be in the future' })
      .refine((b) => {
        const minutes = (Date.parse(b.endsAt) - Date.parse(b.startsAt)) / 60_000;
        return minutes >= 5 && minutes <= 240;
      }, { path: ['endsAt'], message: 'An appointment lasts 5 minutes to 4 hours' }),
  }, async ({ db, me, body }) => {
    await requirePatientAccess(db, me, body.patientId, 'scheduling');
    const doctor = await one(db, `SELECT 1 FROM staff s JOIN users u ON u.id = s.user_id AND u.is_active
      JOIN user_roles r ON r.user_id = u.id AND r.role = 'doctor' WHERE s.id = $1 AND s.hospital_id = $2`, [body.providerId, me.hospitalId]);
    if (!doctor) throw new AppError(422, 'NOT_A_DOCTOR', 'Choose an active doctor of this hospital');
    // The database refuses an overlap; see docs/database.md.
    const a = await one(db, `INSERT INTO appointments (hospital_id, patient_id, provider_id, starts_at, ends_at, reason, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [me.hospitalId, body.patientId, body.providerId, body.startsAt, body.endsAt, body.reason ?? null, me.userId]);
    return created(await one(db, `${VIEW} WHERE a.id = $1`, [a!.id]), { entityId: a!.id, patientId: body.patientId });
  });

  route('get', '/appointments', {
    action: 'appointment.list', roles: ['patient', 'receptionist', 'doctor', 'nurse'],
    query: z.object({ ...pageQuery, from: when.optional(), to: when.optional(), providerId: z.uuid().optional(), status: z.enum(STATUS).optional() }),
  }, async ({ db, me, query }) => {
    const is = (r: Role) => me.roles.includes(r);
    return paged(await rows(db, `${VIEW} WHERE a.hospital_id = $1
        AND ($2::boolean OR a.patient_id = $3 OR a.provider_id = $4 OR s.department_id = $5)
        AND ($6::timestamptz IS NULL OR a.starts_at >= $6) AND ($7::timestamptz IS NULL OR a.starts_at < $7)
        AND ($8::uuid IS NULL OR a.provider_id = $8) AND ($9::appointment_status IS NULL OR a.status = $9)
      ORDER BY a.starts_at, a.id LIMIT $10 OFFSET $11`,
    [me.hospitalId, is('receptionist'), is('patient') ? me.patientId : null, is('doctor') ? me.staffId : null,
      is('nurse') ? me.departmentId : null, query.from ?? null, query.to ?? null, query.providerId ?? null, query.status ?? null,
      ...limits(query)]), query);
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
  }, async ({ db, me, params: { id }, body: { status } }) => {
    const a = await one(db, 'SELECT patient_id, status FROM appointments WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
    if (!a) throw notFound();
    await requirePatientAccess(db, me, a.patientId, 'scheduling');
    const move = MOVES[status];
    if (!move.roles.some((r) => me.roles.includes(r))) {
      throw new Denied(403, 'FORBIDDEN', 'Your role does not allow this action', 'role_not_allowed', { entityId: id, patientId: a.patientId });
    }
    if (!move.from.includes(a.status)) throw conflict('INVALID_TRANSITION', `Cannot change from ${a.status} to ${status}`);
    await db.query('UPDATE appointments SET status = $2 WHERE id = $1', [id, status]);
    return ok(await one(db, `${VIEW} WHERE a.id = $1`, [id]),
      { entityId: id, patientId: a.patientId, metadata: { from: a.status, to: status } });
  });
}
