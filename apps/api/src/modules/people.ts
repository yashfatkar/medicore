// Patients, consent, staff, departments and working hours.
import { z } from 'zod';
import { inCare, requirePatientAccess } from '../access.js';
import { nextNumber, one, rows } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { created, idParam, limits, ok, paged, pageQuery, type Route } from '../http.js';
import { hashPassword } from '../passwords.js';

const PATIENT = 'p.id, p.mrn, p.full_name, p.date_of_birth, p.sex, p.phone, p.created_at';
const name = z.string().trim().min(1).max(200);
const phone = z.string().trim().regex(/^\+?[0-9 -]{7,20}$/, 'Enter a valid phone number');
const scope = z.enum(['treatment', 'data_sharing', 'notifications', 'ai_assistance']);

export function peopleRoutes(route: Route) {
  route('post', '/patients', {
    action: 'patient.create', roles: ['receptionist'],
    body: z.strictObject({
      fullName: name,
      dateOfBirth: z.iso.date().refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10), 'Must be a past date'),
      sex: z.enum(['female', 'male', 'other', 'unknown']),
      phone: phone.optional(),
      treatmentConsent: z.boolean().describe('true only if the patient agreed'),
    }),
  }, async ({ db, me, body }) => {
    const mrn = await nextNumber(db, me.hospitalId, 'patient');
    const patient = await one(db, `INSERT INTO patients AS p (hospital_id, mrn, full_name, date_of_birth, sex, phone)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${PATIENT}`,
    [me.hospitalId, mrn, body.fullName, body.dateOfBirth, body.sex, body.phone ?? null]);
    if (body.treatmentConsent) {
      await db.query(`INSERT INTO consents (hospital_id, patient_id, scope, recorded_by) VALUES ($1, $2, 'treatment', $3)`,
        [me.hospitalId, patient!.id, me.userId]);
    }
    return created(patient, { entityId: patient!.id, patientId: patient!.id });
  });

  route('get', '/patients', {
    action: 'patient.list', roles: ['receptionist', 'billing_officer', 'doctor', 'nurse'],
    query: z.object({ ...pageQuery, search: z.string().trim().max(100).optional() }),
  }, async ({ db, me, query }) => {
    const seesAll = me.roles.some((r) => r === 'receptionist' || r === 'billing_officer');
    const list = await rows(db, `SELECT ${PATIENT} FROM patients p
      WHERE p.hospital_id = $1
        AND ($2::text IS NULL OR strpos(lower(p.full_name), lower($2)) > 0 OR p.mrn = upper($2))
        AND ($3::boolean OR ${inCare('p.id', '$4', '$5', '$6')})
      ORDER BY lower(p.full_name), p.id LIMIT $7 OFFSET $8`,
    [me.hospitalId, query.search || null, seesAll, me.staffId, me.departmentId, me.roles.includes('nurse'), ...limits(query)]);
    return paged(list, query);
  });

  route('get', '/patients/:id', { action: 'patient.read', roles: ['patient', 'receptionist', 'billing_officer', 'doctor', 'nurse'], params: idParam },
    async ({ db, me, params: { id } }) => {
      await requirePatientAccess(db, me, id, 'profile');
      return ok(await one(db, `SELECT ${PATIENT} FROM patients p WHERE p.id = $1`, [id]), { entityId: id, patientId: id });
    });

  route('patch', '/patients/:id', {
    action: 'patient.update', roles: ['receptionist'], params: idParam,
    body: z.strictObject({ fullName: name.optional(), phone: phone.nullable().optional() })
      .refine((b) => Object.keys(b).length > 0, 'Send at least one field'),
  }, async ({ db, me, params: { id }, body }) => {
    await requirePatientAccess(db, me, id, 'profile');
    const patient = await one(db, `UPDATE patients p SET full_name = coalesce($2, full_name),
      phone = CASE WHEN $3 THEN $4 ELSE phone END WHERE id = $1 RETURNING ${PATIENT}`,
    [id, body.fullName ?? null, 'phone' in body, body.phone ?? null]);
    // Names of the changed fields only: the audit log should not collect personal data.
    return ok(patient, { entityId: id, patientId: id, metadata: { fields: Object.keys(body) } });
  });

  // ---- consent ----
  route('get', '/patients/:id/consents', { action: 'consent.list', roles: ['patient', 'receptionist'], params: idParam },
    async ({ db, me, params: { id } }) => {
      await requirePatientAccess(db, me, id, 'consent');
      return ok(await rows(db, `SELECT id, scope, granted_at, expires_at, revoked_at,
          (revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())) AS active
        FROM consents WHERE patient_id = $1 ORDER BY granted_at DESC, id`, [id]), { patientId: id });
    });

  const consentParam = z.object({ id: z.uuid(), scope });
  route('put', '/patients/:id/consents/:scope', {
    action: 'consent.grant', roles: ['patient', 'receptionist'], params: consentParam,
    body: z.strictObject({
      expiresAt: z.iso.datetime({ offset: true }).refine((d) => new Date(d) > new Date(), 'Must be in the future').optional(),
    }),
  }, async ({ db, me, params, body }) => {
    await requirePatientAccess(db, me, params.id, 'consent');
    await db.query('SELECT 1 FROM patients WHERE id = $1 FOR UPDATE', [params.id]); // one change at a time
    await db.query('UPDATE consents SET revoked_at = now() WHERE patient_id = $1 AND scope = $2 AND revoked_at IS NULL',
      [params.id, params.scope]);
    const consent = await one(db, `INSERT INTO consents (hospital_id, patient_id, scope, expires_at, recorded_by)
      VALUES ($1, $2, $3, $4, $5) RETURNING id, scope, granted_at, expires_at`,
    [me.hospitalId, params.id, params.scope, body.expiresAt ?? null, me.userId]);
    return ok(consent, { entityId: consent!.id, patientId: params.id, metadata: { scope: params.scope } });
  });

  route('delete', '/patients/:id/consents/:scope', { action: 'consent.revoke', roles: ['patient', 'receptionist'], params: consentParam },
    async ({ db, me, params }) => {
      await requirePatientAccess(db, me, params.id, 'consent');
      const consent = await one(db, `UPDATE consents SET revoked_at = now()
        WHERE patient_id = $1 AND scope = $2 AND revoked_at IS NULL RETURNING id`, [params.id, params.scope]);
      if (!consent) throw notFound();
      return { status: 204, body: null, entityId: consent.id, patientId: params.id, metadata: { scope: params.scope } };
    });

  // ---- staff, departments, working hours ----
  route('get', '/departments', { action: 'department.list', roles: 'any' }, async ({ db, me }) =>
    ok(await rows(db, 'SELECT id, name FROM departments WHERE hospital_id = $1 ORDER BY name', [me.hospitalId])));

  route('post', '/departments', { action: 'department.create', roles: ['administrator'], body: z.strictObject({ name }) },
    async ({ db, me, body }) => {
      const d = await one(db, 'INSERT INTO departments (hospital_id, name) VALUES ($1, $2) RETURNING id, name', [me.hospitalId, body.name]);
      return created(d, { entityId: d!.id });
    });

  route('get', '/staff', { action: 'staff.list', roles: ['administrator'], query: z.object(pageQuery) },
    async ({ db, me, query }) => paged(await rows(db, `SELECT s.id, s.full_name, u.email, u.is_active, d.name AS department,
        ARRAY(SELECT r.role::text FROM user_roles r WHERE r.user_id = u.id ORDER BY 1) AS roles
      FROM staff s JOIN users u ON u.id = s.user_id LEFT JOIN departments d ON d.id = s.department_id
      WHERE s.hospital_id = $1 ORDER BY s.full_name, s.id LIMIT $2 OFFSET $3`, [me.hospitalId, ...limits(query)]), query));

  route('post', '/staff', {
    action: 'staff.create', roles: ['administrator'],
    body: z.strictObject({
      email: z.string().trim().toLowerCase().pipe(z.email()), password: z.string().min(12).max(200), fullName: name,
      role: z.enum(['receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'administrator']),
      departmentId: z.uuid().optional(),
    }),
  }, async ({ db, me, body }) => {
    const user = await one(db, 'INSERT INTO users (hospital_id, email, password_hash) VALUES ($1, $2, $3) RETURNING id',
      [me.hospitalId, body.email, await hashPassword(body.password)]);
    await db.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [user!.id, body.role]);
    const staff = await one(db, `INSERT INTO staff (hospital_id, user_id, department_id, full_name)
      VALUES ($1, $2, $3, $4) RETURNING id, full_name`, [me.hospitalId, user!.id, body.departmentId ?? null, body.fullName]);
    return created({ ...staff, email: body.email, role: body.role }, { entityId: staff!.id, metadata: { role: body.role } });
  });

  route('patch', '/staff/:id', {
    action: 'staff.update', roles: ['administrator'], params: idParam, body: z.strictObject({ isActive: z.boolean() }),
  }, async ({ db, me, params: { id }, body }) => {
    if (id === me.staffId) throw new AppError(422, 'CANNOT_CHANGE_SELF', 'You cannot change your own account status');
    const user = await one(db, `UPDATE users u SET is_active = $3 FROM staff s
      WHERE s.id = $1 AND s.hospital_id = $2 AND u.id = s.user_id RETURNING u.id`, [id, me.hospitalId, body.isActive]);
    if (!user) throw notFound();
    if (!body.isActive) await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
    return ok({ id, isActive: body.isActive }, { entityId: id, metadata: body });
  });

  route('get', '/providers', { action: 'provider.list', roles: 'any', query: z.object({ ...pageQuery, departmentId: z.uuid().optional() }) },
    async ({ db, me, query }) => paged(await rows(db, `SELECT s.id, s.full_name, d.name AS department
      FROM staff s JOIN users u ON u.id = s.user_id AND u.is_active
        JOIN user_roles r ON r.user_id = u.id AND r.role = 'doctor'
        LEFT JOIN departments d ON d.id = s.department_id
      WHERE s.hospital_id = $1 AND ($2::uuid IS NULL OR s.department_id = $2)
      ORDER BY s.full_name, s.id LIMIT $3 OFFSET $4`, [me.hospitalId, query.departmentId ?? null, ...limits(query)]), query));

  const SCHEDULE = `SELECT weekday, to_char(starts_local, 'HH24:MI') AS starts, to_char(ends_local, 'HH24:MI') AS ends, slot_minutes
    FROM provider_schedules WHERE provider_id = $1 AND hospital_id = $2 ORDER BY weekday, starts_local`;
  route('get', '/providers/:id/schedule', { action: 'schedule.read', roles: 'any', params: idParam },
    async ({ db, me, params: { id } }) => ok(await rows(db, SCHEDULE, [id, me.hospitalId]), { entityId: id }));

  const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
  route('put', '/providers/:id/schedule', {
    action: 'schedule.replace', roles: ['administrator'], params: idParam,
    body: z.strictObject({
      hours: z.array(z.strictObject({
        weekday: z.number().int().min(0).max(6), starts: time, ends: time, slotMinutes: z.number().int().min(5).max(240).default(30),
      }).refine((h) => h.ends > h.starts, 'End must be after start')).max(28)
        .refine((all) => all.every((a, i) => all.every((b, j) => i >= j || a.weekday !== b.weekday || a.ends <= b.starts || b.ends <= a.starts)),
          'Working hours on the same day overlap'),
    }),
  }, async ({ db, me, params: { id }, body }) => {
    const provider = await one(db, 'SELECT id FROM staff WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
    if (!provider) throw notFound();
    await db.query('DELETE FROM provider_schedules WHERE provider_id = $1', [id]);
    for (const h of body.hours) {
      await db.query(`INSERT INTO provider_schedules (hospital_id, provider_id, weekday, starts_local, ends_local, slot_minutes)
        VALUES ($1, $2, $3, $4, $5, $6)`, [me.hospitalId, id, h.weekday, h.starts, h.ends, h.slotMinutes]);
    }
    return ok(await rows(db, SCHEDULE, [id, me.hospitalId]), { entityId: id });
  });

  // ---- audit log ----
  route('get', '/audit-logs', {
    action: 'audit.list', roles: ['administrator'],
    query: z.object({ ...pageQuery, patientId: z.uuid().optional(), outcome: z.enum(['allowed', 'denied', 'failed']).optional() }),
  }, async ({ db, me, query }) => paged(await rows(db, `SELECT a.id, a.created_at, u.email AS actor, a.action, a.entity_id, a.patient_id,
        a.outcome, a.reason, a.request_id, a.metadata
      FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE a.hospital_id = $1 AND ($2::uuid IS NULL OR a.patient_id = $2) AND ($3::text IS NULL OR a.outcome = $3)
      ORDER BY a.created_at DESC, a.id DESC LIMIT $4 OFFSET $5`,
  [me.hospitalId, query.patientId ?? null, query.outcome ?? null, ...limits(query)]), query));
}
