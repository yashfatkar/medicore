// Sends records to, and reads results from, the partner hospital.
import type pg from 'pg';
import type { Logger } from 'pino';
import { activeConsent } from './access.js';
import { one, rows, type Queryable, type Row } from './db.js';
import { allSaved, countTypes, FHIR_TYPE, readOutside, toBundle, mrnSystem, type PatientRecord } from './fhir.js';
import { deliverDue, type Outcome } from './outbox.js';
import { callPartner, PartnerError, type PartnerSettings } from './partner.js';

/** The last 12 months, at most 200 of each kind. No notes, diagnoses, prescriptions or bills. */
async function loadRecord(db: Queryable, patientId: string): Promise<PatientRecord> {
  const patient = (await one(db, `SELECT p.id, p.mrn, p.full_name, p.sex, p.date_of_birth, h.code AS hospital_code
    FROM patients p JOIN hospitals h ON h.id = p.hospital_id WHERE p.id = $1`, [patientId]))!;
  const year = `> now() - interval '12 months'`;
  return {
    patient,
    appointments: await rows(db, `SELECT a.id, a.status, a.starts_at, a.ends_at, s.full_name AS provider_name FROM appointments a JOIN staff s ON s.id = a.provider_id
      WHERE a.patient_id = $1 AND a.status <> 'held' AND a.starts_at ${year} ORDER BY a.starts_at DESC, a.id LIMIT 200`, [patientId]),
    encounters: await rows(db, `SELECT id, status, started_at, ended_at, appointment_id FROM encounters
      WHERE patient_id = $1 AND status <> 'cancelled' AND started_at ${year} ORDER BY started_at DESC, id LIMIT 200`, [patientId]),
    // Only the result that is valid now. A replaced value must not travel to another hospital.
    results: await rows(db, `SELECT l.*, o.test_code, o.test_name, o.encounter_id, o.ordered_at, o.collected_at FROM lab_results l JOIN lab_orders o ON o.id = l.lab_order_id
      WHERE l.patient_id = $1 AND l.resulted_at ${year} AND NOT EXISTS (SELECT 1 FROM lab_results n WHERE n.corrects_id = l.id)
      ORDER BY l.resulted_at DESC, l.id LIMIT 200`, [patientId]),
  };
}

export async function sendExchange(pool: pg.Pool, partner: PartnerSettings, x: Row): Promise<Outcome> {
  const allowed = await one(pool, `SELECT ${activeConsent('$1::uuid', 'data_sharing')} AS yes`, [x.patientId]);
  if (!allowed!.yes) return { status: 'skipped', note: 'no_consent' }; // withdrawn while the request was waiting
  const bundle = toBundle(await loadRecord(pool, x.patientId));
  const answer = await callPartner(partner, 'POST', '/fhir', { body: bundle, type: FHIR_TYPE, idempotencyKey: x.id });
  if (!allSaved(answer, bundle.entry!.length)) throw new PartnerError('not_confirmed', true);
  const counts = countTypes(bundle);
  await pool.query(`INSERT INTO audit_logs (hospital_id, action, entity_type, entity_id, patient_id, outcome, metadata)
    VALUES ($1, 'exchange.sent', 'exchange', $2, $3, 'allowed', $4)`, [x.hospitalId, x.id, x.patientId, JSON.stringify(counts)]);
  return { status: 'sent', set: { sent_counts: JSON.stringify(counts) } };
}

export const deliverExchanges = (pool: pg.Pool, logger: Logger, partner: PartnerSettings) =>
  deliverDue(pool, logger, 'record_exchanges', (x) => sendExchange(pool, partner, x), 10);

export async function fetchOutside(partner: PartnerSettings, hospitalCode: string, mrn: string) {
  const system = mrnSystem(hospitalCode);
  const answer = await callPartner(partner, 'GET', `/fhir/Observation?${new URLSearchParams({ 'patient.identifier': `${system}|${mrn}`, _count: '50' })}`, { type: FHIR_TYPE });
  const read = readOutside(answer, system, mrn);
  if (!read) throw new PartnerError('answer_not_readable', false);
  return read;
}
