/** Every error code of the API with its meaning. A code that is missing here does not compile. */
export const ERRORS = {
  // any request
  VALIDATION_ERROR: [400, 'A value is missing or invalid. "details" names the fields'],
  BAD_REQUEST: [400, 'The request could not be read, for example broken JSON'],
  UNAUTHENTICATED: [401, 'No login, or it has ended. Refresh the token or log in again'],
  FORBIDDEN: [403, 'Your role does not allow this'],
  NOT_FOUND: [404, 'Does not exist, or you may not know that it exists'],
  METHOD_NOT_ALLOWED: [405, 'This address does not accept this method'],
  BODY_TOO_LARGE: [413, 'The request body is too large'],
  TEMPORARILY_UNAVAILABLE: [503, 'The database does not answer. Nothing was saved. Try again in a moment'],
  INTERNAL_ERROR: [500, 'Something went wrong. Report the request id'],
  ALREADY_EXISTS: [409, 'A record with these details already exists'],
  INVALID_REFERENCE: [422, 'A linked record does not exist'],
  RULE_VIOLATION: [422, 'The values break a data rule'],
  INVALID_TRANSITION: [409, 'This step is not possible in the current state'],
  IDEMPOTENCY_KEY_REQUIRED: [400, 'The Idempotency-Key header is missing or not valid'],
  IDEMPOTENCY_KEY_REUSED: [422, 'This key was already used for a different request'],
  // login and accounts
  INVALID_CREDENTIALS: [401, 'Email or password is wrong'],
  TOO_MANY_ATTEMPTS: [429, 'Too many login attempts. Wait 15 minutes'],
  CANNOT_CHANGE_SELF: [422, 'You cannot switch your own account on or off'],
  // consent
  CONSENT_REQUIRED: [403, 'The patient has no active treatment consent'],
  SHARING_CONSENT_REQUIRED: [403, 'The patient has not agreed to share records'],
  AI_CONSENT_REQUIRED: [403, 'The patient has not agreed that AI may use the records'],
  // appointments and waiting list
  SLOT_TAKEN: [409, 'The doctor already has an appointment at this time'],
  PATIENT_BUSY: [409, 'The patient already has an appointment at this time'],
  OUTSIDE_WORKING_HOURS: [422, 'The doctor does not work at this time'],
  DOCTOR_ON_LEAVE: [422, 'The doctor is on leave at this time'],
  NOT_A_DOCTOR: [422, 'Choose an active doctor of this hospital'],
  TOO_EARLY: [409, 'Not possible before the day or time of the appointment'],
  HAS_APPOINTMENTS: [409, 'Appointments are in the way. "details" lists them'],
  NO_OFFER: [409, 'There is no open offer'],
  OFFER_EXPIRED: [409, 'The offer has expired'],
  // visits, prescriptions, lab
  NOT_CHECKED_IN: [409, 'The patient must be checked in first'],
  NOT_YOUR_ENCOUNTER: [403, 'Only the doctor of the visit can change it'],
  ENCOUNTER_CLOSED: [409, 'The visit is closed and cannot be changed'],
  ENCOUNTER_HAS_RECORDS: [409, 'The visit has clinical records. Complete it instead'],
  NOT_YOUR_PRESCRIPTION: [403, 'Only the prescribing doctor can change it'],
  NOT_YOUR_ORDER: [403, 'Only the ordering doctor can cancel it'],
  PATIENT_MISMATCH: [422, 'The patient number on the sample belongs to somebody else'],
  // bills
  EMPTY_INVOICE: [422, 'The total of the invoice is zero'],
  OVERPAYMENT: [422, 'The payment is higher than the open amount'],
  // reports and files
  PERIOD_TOO_LARGE: [422, 'Too many records. Choose a shorter period'],
  FILE_PROBLEM: [422, 'The file cannot be used. The message says why'],
  REPORTS_OFF: [503, 'Reports are switched off'],
  REPORTS_BUSY: [503, 'Other reports are running'],
  REPORTS_UNAVAILABLE: [503, 'The report service does not answer'],
  // other hospital and messages
  ALREADY_WAITING: [409, 'These records are already being sent'],
  EXCHANGE_OFF: [503, 'Exchange with other hospitals is switched off'],
  EXCHANGE_BUSY: [503, 'Other requests to the other hospital are running'],
  PARTNER_UNAVAILABLE: [503, 'The other hospital does not answer'],
  BAD_SIGNATURE: [401, 'The signature of the delivery report is missing, wrong or too old'],
  // assistant and helper
  ASSISTANT_OFF: [503, 'The assistant is switched off'],
  ASSISTANT_BUDGET: [503, 'The assistant has reached its limit for today'],
  ASSISTANT_UNAVAILABLE: [503, 'The AI service does not answer'],
  TOO_MANY_QUESTIONS: [429, 'Too many questions in 10 minutes'],
  UNKNOWN_PROMPT: [422, 'This prompt version does not exist'],
  SAME_DOCUMENT: [409, 'An approved document with this title and text exists'],
  HELPER_OFF: [503, 'The appointment helper is switched off'],
  RUN_BUSY: [409, 'The helper is already working on this request'],
  RUN_EXPIRED: [409, 'The request or proposal is too old'],
  TOO_MANY_MESSAGES: [409, 'The conversation is too long. Start again'],
  PROPOSAL_CHANGED: [409, 'The proposal is not the one that was on the screen'],
  CANNOT_UNDO: [409, 'This cannot be undone, or not any more'],
  APPOINTMENT_CHANGED: [409, 'The appointment was changed in the meantime'],
  TIME_PASSED: [409, 'This time has passed'],
} as const satisfies Record<string, readonly [number, string]>;
export type ErrorCode = keyof typeof ERRORS;

export class AppError extends Error {
  constructor(readonly status: number, readonly code: ErrorCode, message: string, readonly details?: unknown) {
    super(message);
  }
}

/** A refusal. `reason` goes to the audit log only; the caller sees `message`. */
export class Denied extends AppError {
  constructor(status: number, code: ErrorCode, message: string, readonly reason: string,
    readonly target: { entityId?: string; patientId?: string } = {}) {
    super(status, code, message);
  }
}

/** Unknown id, or an id of another hospital. Audited, because it may be probing. */
export const notFound = () => new Denied(404, 'NOT_FOUND', 'Record not found', 'not_found_in_hospital');
export const conflict = (code: ErrorCode, message: string) => new AppError(409, code, message);

/** The database is away or refuses connections. Nothing was saved, so trying again is safe. */
export function isDatabaseDown(err: unknown): boolean {
  const { code = '', message = '' } = (err ?? {}) as { code?: string; message?: string };
  return /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|57P0[123]|53300|55000|08...)$/.test(code) || /timeout exceeded when trying to connect|Connection terminated/.test(message);
}
export const databaseDown = () => new AppError(503, 'TEMPORARILY_UNAVAILABLE', 'MediCore has a problem right now. Nothing was saved. Please try again in a moment');

/** Turns a database rule violation into a safe, useful answer. */
export function fromDatabase(err: unknown): unknown {
  if (!(err instanceof AppError) && isDatabaseDown(err)) return databaseDown();
  const e = err as { code?: string; constraint?: string } | null;
  if (e?.constraint === 'appointments_no_patient_overlap') {
    return conflict('PATIENT_BUSY', 'The patient already has an appointment at this time');
  }
  if (e?.constraint === 'allowed_transitions') return conflict('INVALID_TRANSITION', 'This status change is not allowed');
  switch (e?.code) {
    case '23P01': return conflict('SLOT_TAKEN', 'The doctor already has an appointment at this time');
    case '23505': return conflict('ALREADY_EXISTS', 'A record with these details already exists');
    case '23503': return new AppError(422, 'INVALID_REFERENCE', 'A linked record does not exist');
    // Two changes blocked each other, also after several attempts. Nothing was saved.
    case '40P01': case '40001': return databaseDown();
    case '23514': return new AppError(422, 'RULE_VIOLATION', 'The values break a data rule');
    default: return err;
  }
}
