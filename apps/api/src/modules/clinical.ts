// Visits (encounters), diagnoses, prescriptions and lab work.
import { z } from 'zod';
import { activeConsent, requirePatientAccess, type Me } from '../access.js';
import { one, rows, type Queryable, type Row } from '../db.js';
import { AppError, conflict, Denied, notFound } from '../errors.js';
import { created, idParam, limits, ok, paged, pageQuery, type Route } from '../http.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ENCOUNTER = `SELECT e.id, e.patient_id, e.provider_id, s.full_name AS provider_name, e.appointment_id, e.status,
  e.notes, e.started_at, e.ended_at FROM encounters e JOIN staff s ON s.id = e.provider_id`;

/** Loads an open visit for a change. Only its own doctor may change it. */
async function openEncounter(db: Queryable, me: Me, id: string): Promise<Row> {
  const e = await one(db, 'SELECT * FROM encounters WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
  if (!e) throw notFound();
  await requirePatientAccess(db, me, e.patientId, 'clinical');
  if (e.providerId !== me.staffId) {
    throw new Denied(403, 'NOT_YOUR_ENCOUNTER', 'Only the doctor of this visit can change it', 'not_encounter_doctor', { entityId: id, patientId: e.patientId });
  }
  if (e.status !== 'open') throw conflict('ENCOUNTER_CLOSED', 'This visit is already closed');
  return e;
}

const PRESCRIPTIONS = `SELECT r.id, r.encounter_id, r.status, r.created_at, s.full_name AS prescribed_by,
    (SELECT coalesce(json_agg(json_build_object('medication', i.medication, 'dose', i.dose, 'frequency', i.frequency,
      'durationDays', i.duration_days) ORDER BY i.medication, i.id), '[]') FROM prescription_items i WHERE i.prescription_id = r.id) AS items
  FROM prescriptions r JOIN staff s ON s.id = r.prescribed_by`;
const LAB_ORDERS = `SELECT o.id, o.patient_id, p.full_name AS patient_name, o.encounter_id, o.test_code, o.test_name, o.status,
    o.ordered_at, o.collected_at,
    (SELECT coalesce(json_agg(json_build_object('id', l.id, 'valueNumeric', l.value_numeric, 'valueText', l.value_text, 'unit', l.unit,
      'referenceLow', l.reference_low, 'referenceHigh', l.reference_high, 'correctsId', l.corrects_id, 'resultedAt', l.resulted_at)
      ORDER BY l.resulted_at, l.id), '[]') FROM lab_results l WHERE l.lab_order_id = o.id) AS results
  FROM lab_orders o JOIN patients p ON p.id = o.patient_id`;

export function clinicalRoutes(route: Route) {
  route('post', '/encounters', { action: 'encounter.start', roles: ['doctor'], body: z.strictObject({ appointmentId: z.uuid() }) },
    async ({ db, me, body }) => {
      const a = await one(db, 'SELECT * FROM appointments WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [body.appointmentId, me.hospitalId]);
      if (!a) throw notFound();
      if (a.providerId !== me.staffId) {
        throw new Denied(404, 'NOT_FOUND', 'Record not found', 'not_appointment_doctor', { patientId: a.patientId });
      }
      await requirePatientAccess(db, me, a.patientId, 'clinical');
      if (a.status !== 'checked_in') throw conflict('NOT_CHECKED_IN', 'The patient must be checked in first');
      await db.query(`UPDATE appointments SET status = 'in_progress' WHERE id = $1`, [a.id]);
      const e = await one(db, `INSERT INTO encounters (hospital_id, patient_id, provider_id, appointment_id)
        VALUES ($1, $2, $3, $4) RETURNING id`, [me.hospitalId, a.patientId, me.staffId, a.id]);
      return created(await one(db, `${ENCOUNTER} WHERE e.id = $1`, [e!.id]), { entityId: e!.id, patientId: a.patientId });
    });

  route('get', '/encounters/:id', { action: 'encounter.read', roles: ['patient', 'doctor', 'nurse'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const e = await one(db, `${ENCOUNTER} WHERE e.id = $1 AND e.hospital_id = $2`, [id, me.hospitalId]);
      if (!e) throw notFound();
      await requirePatientAccess(db, me, e.patientId, 'clinical');
      const diagnoses = await rows(db, 'SELECT id, code, description, is_primary FROM diagnoses WHERE encounter_id = $1 ORDER BY is_primary DESC, code', [id]);
      return ok({ ...e, diagnoses }, { entityId: id, patientId: e.patientId });
    });

  route('get', '/patients/:id/encounters', { action: 'encounter.list', roles: ['patient', 'doctor', 'nurse'], params: idParam, query: z.object(pageQuery) },
    async ({ db, me, params: { id }, query }) => {
      await requirePatientAccess(db, me, id, 'clinical');
      return paged(await rows(db, `${ENCOUNTER} WHERE e.patient_id = $1 ORDER BY e.started_at DESC, e.id LIMIT $2 OFFSET $3`,
        [id, ...limits(query)]), query, { patientId: id });
    });

  route('patch', '/encounters/:id', { action: 'encounter.update', roles: ['doctor'], params: idParam, body: z.strictObject({ notes: z.string().trim().max(10_000) }) },
    async ({ db, me, params: { id }, body }) => {
      const e = await openEncounter(db, me, id);
      await db.query('UPDATE encounters SET notes = $2 WHERE id = $1', [id, body.notes]);
      return ok(await one(db, `${ENCOUNTER} WHERE e.id = $1`, [id]), { entityId: id, patientId: e.patientId });
    });

  route('post', '/encounters/:id/complete', { action: 'encounter.complete', roles: ['doctor'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const e = await openEncounter(db, me, id);
      await db.query(`UPDATE encounters SET status = 'completed', ended_at = now() WHERE id = $1`, [id]);
      await db.query(`UPDATE appointments SET status = 'completed' WHERE id = $1`, [e.appointmentId]);
      return ok(await one(db, `${ENCOUNTER} WHERE e.id = $1`, [id]), { entityId: id, patientId: e.patientId });
    });

  // For a visit opened by mistake. Once care is recorded it must be completed instead.
  route('post', '/encounters/:id/cancel', { action: 'encounter.cancel', roles: ['doctor'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const e = await openEncounter(db, me, id);
      const used = await one(db, `SELECT EXISTS (SELECT 1 FROM diagnoses WHERE encounter_id = $1)
        OR EXISTS (SELECT 1 FROM prescriptions WHERE encounter_id = $1 AND status <> 'cancelled')
        OR EXISTS (SELECT 1 FROM lab_orders WHERE encounter_id = $1 AND status <> 'cancelled') AS yes`, [id]);
      if (used!.yes) throw conflict('ENCOUNTER_HAS_RECORDS', 'This visit has clinical records. Complete it instead');
      await db.query(`UPDATE encounters SET status = 'cancelled', ended_at = now() WHERE id = $1`, [id]);
      await db.query(`UPDATE appointments SET status = 'cancelled' WHERE id = $1`, [e.appointmentId]);
      return ok(await one(db, `${ENCOUNTER} WHERE e.id = $1`, [id]), { entityId: id, patientId: e.patientId });
    });

  route('post', '/encounters/:id/diagnoses', {
    action: 'diagnosis.create', roles: ['doctor'], params: idParam,
    body: z.strictObject({ code: text(20), description: text(500), isPrimary: z.boolean().default(false) }),
  }, async ({ db, me, params: { id }, body }) => {
    const e = await openEncounter(db, me, id);
    const d = await one(db, `INSERT INTO diagnoses (hospital_id, encounter_id, patient_id, code, description, is_primary, recorded_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, code, description, is_primary`,
    [me.hospitalId, id, e.patientId, body.code.toUpperCase(), body.description, body.isPrimary, me.staffId]);
    return created(d, { entityId: d!.id, patientId: e.patientId });
  });

  // ---- prescriptions ----
  route('post', '/encounters/:id/prescriptions', {
    action: 'prescription.create', roles: ['doctor'], params: idParam,
    body: z.strictObject({
      items: z.array(z.strictObject({
        medication: text(200), dose: text(100), frequency: text(100), durationDays: z.number().int().min(1).max(365),
      })).min(1).max(20)
        .refine((all) => new Set(all.map((i) => i.medication.toLowerCase())).size === all.length, 'The same medication is listed twice'),
    }),
  }, async ({ db, me, params: { id }, body }) => {
    const e = await openEncounter(db, me, id);
    const r = await one(db, `INSERT INTO prescriptions (hospital_id, encounter_id, patient_id, prescribed_by, status)
      VALUES ($1, $2, $3, $4, 'active') RETURNING id`, [me.hospitalId, id, e.patientId, me.staffId]);
    for (const i of body.items) {
      await db.query('INSERT INTO prescription_items (prescription_id, medication, dose, frequency, duration_days) VALUES ($1, $2, $3, $4, $5)',
        [r!.id, i.medication, i.dose, i.frequency, i.durationDays]);
    }
    return created(await one(db, `${PRESCRIPTIONS} WHERE r.id = $1`, [r!.id]), { entityId: r!.id, patientId: e.patientId });
  });

  route('get', '/patients/:id/prescriptions', { action: 'prescription.list', roles: ['patient', 'doctor', 'nurse'], params: idParam, query: z.object(pageQuery) },
    async ({ db, me, params: { id }, query }) => {
      await requirePatientAccess(db, me, id, 'clinical');
      return paged(await rows(db, `${PRESCRIPTIONS} WHERE r.patient_id = $1 ORDER BY r.created_at DESC, r.id LIMIT $2 OFFSET $3`,
        [id, ...limits(query)]), query, { patientId: id });
    });

  for (const [verb, status] of [['cancel', 'cancelled'], ['complete', 'completed']] as const) {
    route('post', `/prescriptions/:id/${verb}`, { action: `prescription.${verb}`, roles: ['doctor'], params: idParam },
      async ({ db, me, params: { id } }) => {
        const r = await one(db, 'SELECT * FROM prescriptions WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
        if (!r) throw notFound();
        await requirePatientAccess(db, me, r.patientId, 'clinical');
        if (r.prescribedBy !== me.staffId) {
          throw new Denied(403, 'NOT_YOUR_PRESCRIPTION', 'Only the prescribing doctor can change it', 'not_prescriber', { entityId: id, patientId: r.patientId });
        }
        if (r.status !== 'active') throw conflict('INVALID_TRANSITION', `Cannot ${verb} a ${r.status} prescription`);
        await db.query('UPDATE prescriptions SET status = $2 WHERE id = $1', [id, status]);
        return ok(await one(db, `${PRESCRIPTIONS} WHERE r.id = $1`, [id]), { entityId: id, patientId: r.patientId });
      });
  }

  // ---- lab ----
  route('post', '/encounters/:id/lab-orders', {
    action: 'lab_order.create', roles: ['doctor'], params: idParam, body: z.strictObject({ testCode: text(30), testName: text(200) }),
  }, async ({ db, me, params: { id }, body }) => {
    const e = await openEncounter(db, me, id);
    const o = await one(db, `INSERT INTO lab_orders (hospital_id, encounter_id, patient_id, ordered_by, test_code, test_name)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [me.hospitalId, id, e.patientId, me.staffId, body.testCode.toUpperCase(), body.testName]);
    return created(await one(db, `${LAB_ORDERS} WHERE o.id = $1`, [o!.id]), { entityId: o!.id, patientId: e.patientId });
  });

  route('get', '/lab-orders', {
    action: 'lab_order.queue', roles: ['lab_technician'],
    query: z.object({ ...pageQuery, status: z.enum(['ordered', 'collected', 'resulted']).default('ordered') }),
  }, async ({ db, me, query }) => paged(await rows(db, `${LAB_ORDERS}
      WHERE o.hospital_id = $1 AND o.status = $2 AND ${activeConsent('o.patient_id')}
      ORDER BY o.ordered_at, o.id LIMIT $3 OFFSET $4`, [me.hospitalId, query.status, ...limits(query)]), query));

  route('get', '/patients/:id/lab-orders', { action: 'lab_order.list', roles: ['patient', 'doctor', 'nurse', 'lab_technician'], params: idParam, query: z.object(pageQuery) },
    async ({ db, me, params: { id }, query }) => {
      await requirePatientAccess(db, me, id, 'lab');
      return paged(await rows(db, `${LAB_ORDERS} WHERE o.patient_id = $1 ORDER BY o.ordered_at DESC, o.id LIMIT $2 OFFSET $3`,
        [id, ...limits(query)]), query, { patientId: id });
    });

  async function labOrder(db: Queryable, me: Me, id: string) {
    const o = await one(db, 'SELECT * FROM lab_orders WHERE id = $1 AND hospital_id = $2 FOR UPDATE', [id, me.hospitalId]);
    if (!o) throw notFound();
    await requirePatientAccess(db, me, o.patientId, 'lab');
    return o;
  }

  route('post', '/lab-orders/:id/collect', { action: 'lab_order.collect', roles: ['lab_technician'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const o = await labOrder(db, me, id);
      if (o.status !== 'ordered') throw conflict('INVALID_TRANSITION', `Cannot collect a sample for a ${o.status} order`);
      await db.query(`UPDATE lab_orders SET status = 'collected', collected_at = now() WHERE id = $1`, [id]);
      return ok(await one(db, `${LAB_ORDERS} WHERE o.id = $1`, [id]), { entityId: id, patientId: o.patientId });
    });

  route('post', '/lab-orders/:id/cancel', { action: 'lab_order.cancel', roles: ['doctor'], params: idParam },
    async ({ db, me, params: { id } }) => {
      const o = await labOrder(db, me, id);
      if (o.orderedBy !== me.staffId) {
        throw new Denied(403, 'NOT_YOUR_ORDER', 'Only the ordering doctor can cancel it', 'not_ordering_doctor', { entityId: id, patientId: o.patientId });
      }
      if (o.status !== 'ordered' && o.status !== 'collected') throw conflict('INVALID_TRANSITION', `Cannot cancel a ${o.status} order`);
      await db.query(`UPDATE lab_orders SET status = 'cancelled' WHERE id = $1`, [id]);
      return ok(await one(db, `${LAB_ORDERS} WHERE o.id = $1`, [id]), { entityId: id, patientId: o.patientId });
    });

  route('post', '/lab-orders/:id/results', {
    action: 'lab_result.create', roles: ['lab_technician'], params: idParam,
    body: z.strictObject({
      // The technician types the patient number printed on the sample. A mismatch is refused.
      labelMrn: text(30),
      valueNumeric: z.number().optional(), valueText: text(1000).optional(), unit: text(30).optional(),
      referenceLow: z.number().optional(), referenceHigh: z.number().optional(),
      correctsId: z.uuid().optional(),
    }).refine((b) => (b.valueNumeric === undefined) !== (b.valueText === undefined), { path: ['valueNumeric'], message: 'Send either a number or a text value' })
      .refine((b) => b.valueNumeric === undefined || b.unit, { path: ['unit'], message: 'A number needs a unit' })
      .refine((b) => b.referenceLow === undefined || b.referenceHigh === undefined || b.referenceLow <= b.referenceHigh,
        { path: ['referenceLow'], message: 'Low limit is above the high limit' }),
  }, async ({ db, me, params: { id }, body }) => {
    const o = await labOrder(db, me, id);
    const patient = await one(db, 'SELECT mrn FROM patients WHERE id = $1', [o.patientId]);
    if (body.labelMrn.toUpperCase() !== patient!.mrn) {
      throw new AppError(422, 'PATIENT_MISMATCH', 'The patient number on the sample does not match this order');
    }
    if (o.status !== (body.correctsId ? 'resulted' : 'collected')) {
      throw conflict('INVALID_TRANSITION', body.correctsId ? 'There is no result to correct yet'
        : o.status === 'resulted' ? 'A result exists. Send correctsId to correct it' : 'Collect the sample first');
    }
    const l = await one(db, `INSERT INTO lab_results (hospital_id, lab_order_id, patient_id, value_numeric, value_text, unit,
        reference_low, reference_high, corrects_id, recorded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [me.hospitalId, id, o.patientId, body.valueNumeric ?? null, body.valueText ?? null, body.unit ?? null,
      body.referenceLow ?? null, body.referenceHigh ?? null, body.correctsId ?? null, me.staffId]);
    await db.query(`UPDATE lab_orders SET status = 'resulted' WHERE id = $1`, [id]);
    return created(await one(db, `${LAB_ORDERS} WHERE o.id = $1`, [id]),
      { entityId: l!.id, patientId: o.patientId, metadata: { correction: Boolean(body.correctsId) } });
  });
}
