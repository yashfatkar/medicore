// WHO MAY SEE WHAT. Every patient record check goes through this file.
import { one, type Queryable } from './db.js';
import { Denied } from './errors.js';

export type Role = 'patient' | 'receptionist' | 'doctor' | 'nurse' | 'lab_technician' | 'billing_officer' | 'administrator';
export interface Me {
  userId: string; sessionId: string; hospitalId: string; roles: Role[];
  staffId: string | null; departmentId: string | null; patientId: string | null;
}

export type Area = 'profile' | 'scheduling' | 'clinical' | 'lab' | 'billing' | 'consent';
/**
 * self         only their own record
 * any          any patient of their hospital
 * care         only patients they (doctor) or their department (nurse) look after
 * care+consent the same, and the patient's treatment consent must be active
 * consent      any patient whose treatment consent is active
 */
type Rule = 'self' | 'any' | 'care' | 'care+consent' | 'consent';

export const RULES: Record<Area, Partial<Record<Role, Rule>>> = {
  profile:    { patient: 'self', receptionist: 'any', billing_officer: 'any', doctor: 'care', nurse: 'care' },
  scheduling: { patient: 'self', receptionist: 'any', doctor: 'care', nurse: 'care' },
  clinical:   { patient: 'self', doctor: 'care+consent', nurse: 'care+consent' },
  lab:        { patient: 'self', doctor: 'care+consent', nurse: 'care+consent', lab_technician: 'consent' },
  billing:    { patient: 'self', billing_officer: 'any' },
  consent:    { patient: 'self', receptionist: 'any' },
};

/** SQL: does the patient have this consent right now? */
export const activeConsent = (patientSql: string, scope = 'treatment') => `EXISTS (
  SELECT 1 FROM consents c WHERE c.patient_id = ${patientSql} AND c.scope = '${scope}'
    AND c.revoked_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > now()))`;

/** SQL: is the patient under this doctor ($staff) or this nurse's department ($dept)? */
export const inCare = (patientSql: string, staff: string, dept: string, isNurse: string) => `(
  EXISTS (SELECT 1 FROM appointments a JOIN staff s ON s.id = a.provider_id
    WHERE a.patient_id = ${patientSql} AND a.status NOT IN ('held', 'cancelled', 'no_show')
      AND (a.provider_id = ${staff}::uuid OR (${isNurse}::boolean AND s.department_id = ${dept}::uuid)))
  OR EXISTS (SELECT 1 FROM encounters e JOIN staff s ON s.id = e.provider_id
    WHERE e.patient_id = ${patientSql}
      AND (e.provider_id = ${staff}::uuid OR (${isNurse}::boolean AND s.department_id = ${dept}::uuid))))`;

export async function requirePatientAccess(db: Queryable, me: Me, patientId: string, area: Area): Promise<void> {
  const facts = await one(db, `SELECT ${activeConsent('p.id')} AS consent,
      ${inCare('p.id', '$3', '$4', '$5')} AS care
    FROM patients p WHERE p.id = $1 AND p.hospital_id = $2`,
  [patientId, me.hospitalId, me.staffId, me.departmentId, me.roles.includes('nurse')]);
  // "Not yours" and "does not exist" look the same, so ids cannot be probed.
  const hidden = (reason: string, target = {}) => new Denied(404, 'NOT_FOUND', 'Record not found', reason, target);
  if (!facts) throw hidden('patient_not_in_hospital', { entityId: patientId });

  let consentMissing = false;
  for (const role of me.roles) {
    const rule = RULES[area][role];
    if (rule === 'any') return;
    if (rule === 'self' && me.patientId === patientId) return;
    if (rule === 'care' && facts.care) return;
    if (rule === 'consent' || (rule === 'care+consent' && facts.care)) {
      if (facts.consent) return;
      consentMissing = true;
    }
  }
  if (consentMissing) {
    throw new Denied(403, 'CONSENT_REQUIRED', 'The patient has no active treatment consent', 'no_active_consent', { patientId });
  }
  throw hidden('no_relationship', { patientId });
}
