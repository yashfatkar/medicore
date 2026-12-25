export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

/** A refusal. `reason` goes to the audit log only; the caller sees `message`. */
export class Denied extends AppError {
  constructor(status: number, code: string, message: string, readonly reason: string,
    readonly target: { entityId?: string; patientId?: string } = {}) {
    super(status, code, message);
  }
}

/** Unknown id, or an id of another hospital. Audited, because it may be probing. */
export const notFound = () => new Denied(404, 'NOT_FOUND', 'Record not found', 'not_found_in_hospital');
export const conflict = (code: string, message: string) => new AppError(409, code, message);

/** Turns a database rule violation into a safe, useful answer. */
export function fromDatabase(err: unknown): unknown {
  const e = err as { code?: string; constraint?: string } | null;
  if (e?.constraint === 'appointments_no_patient_overlap') {
    return conflict('PATIENT_BUSY', 'The patient already has an appointment at this time');
  }
  if (e?.constraint === 'allowed_transitions') return conflict('INVALID_TRANSITION', 'This status change is not allowed');
  switch (e?.code) {
    case '23P01': return conflict('SLOT_TAKEN', 'The doctor already has an appointment at this time');
    case '23505': return conflict('ALREADY_EXISTS', 'A record with these details already exists');
    case '23503': return new AppError(422, 'INVALID_REFERENCE', 'A linked record does not exist');
    case '23514': return new AppError(422, 'RULE_VIOLATION', 'The values break a data rule');
    default: return err;
  }
}
