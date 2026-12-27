// What the code cannot say about itself: a sentence, an example, the shape of the answer, and the special errors.
// Path, method, roles, inputs and common errors come from the code.
import type { z } from 'zod';
import type { ErrorCode } from '../errors.js';
import * as s from './shapes.js';

export interface Doc {
  tag: string; summary: string; more?: string;
  /** null: an empty answer (204). */
  answer: z.ZodType | null; list?: boolean; paged?: boolean; created?: boolean; extra?: Record<string, z.ZodType>;
  example?: object; errors?: ErrorCode[];
}
const P = '9b2f6c1e-3d4a-4c5b-8e6f-1a2b3c4d5e6f', D = '1c7d8e9f-2a3b-4c4d-8e5f-6a7b8c9d0e1f', E = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
const TIME = { startsAt: '2030-01-07T10:00:00+05:30', endsAt: '2030-01-07T10:30:00+05:30' };
const one = (tag: string, summary: string, answer: z.ZodType | null, more: Partial<Doc> = {}): Doc => ({ tag, summary, answer, ...more });
const page = (tag: string, summary: string, answer: z.ZodType, more: Partial<Doc> = {}): Doc => ({ tag, summary, answer, list: true, paged: true, ...more });
const care: ErrorCode[] = ['CONSENT_REQUIRED'];
const visit: ErrorCode[] = ['CONSENT_REQUIRED', 'NOT_YOUR_ENCOUNTER', 'ENCOUNTER_CLOSED'];
const slot: ErrorCode[] = ['SLOT_TAKEN', 'PATIENT_BUSY', 'NOT_A_DOCTOR', 'OUTSIDE_WORKING_HOURS', 'DOCTOR_ON_LEAVE'];
const report: ErrorCode[] = ['REPORTS_OFF', 'REPORTS_BUSY', 'REPORTS_UNAVAILABLE'];
const ai: ErrorCode[] = ['ASSISTANT_OFF', 'ASSISTANT_BUDGET', 'TOO_MANY_QUESTIONS'];

export const CONTRACT: Record<string, Doc> = {
  'get /auth/me': one('Login', 'Who am I?', s.Me),
  'post /auth/logout': one('Login', 'Log out', null, { more: 'Ends the session and all its tokens.' }),

  'post /patients': one('Patients', 'Register a patient', s.Patient, { created: true, example: { fullName: 'Test Patient Four', dateOfBirth: '1990-05-04', sex: 'female', phone: '+91 90000 00000', treatmentConsent: true } }),
  'get /patients': page('Patients', 'Find patients', s.Patient, { more: 'Doctors and nurses find only patients in their care.' }),
  'get /patients/:id': one('Patients', 'Read a patient', s.Patient),
  'patch /patients/:id': one('Patients', 'Correct a name or phone number', s.Patient, { example: { phone: '+91 90000 00001' } }),

  'get /patients/:id/consents': one('Consent', 'List consents', s.Consent, { list: true }),
  'put /patients/:id/consents/:scope': one('Consent', 'Give consent', s.NewConsent, { more: 'Without `expiresAt` it is valid until it is withdrawn.', example: { expiresAt: '2030-12-31T00:00:00+05:30' } }),
  'delete /patients/:id/consents/:scope': one('Consent', 'Withdraw consent', null, { more: 'Works at once: the next request that needs the consent is refused.' }),

  'get /departments': one('Staff', 'List departments', s.Department, { list: true }),
  'post /departments': one('Staff', 'Add a department', s.Department, { created: true, example: { name: 'Orthopaedics' }, errors: ['ALREADY_EXISTS'] }),
  'get /staff': page('Staff', 'List staff', s.Staff),
  'post /staff': one('Staff', 'Add a staff member', s.NewStaff, { created: true, example: { email: 'new.nurse@blr.example.test', password: 'choose-a-long-one', fullName: 'New Nurse Demo', role: 'nurse' }, errors: ['ALREADY_EXISTS', 'INVALID_REFERENCE'] }),
  'patch /staff/:id': one('Staff', 'Switch an account on or off', s.StaffStatus, { more: 'Switching off ends all sessions at once.', example: { isActive: false }, errors: ['CANNOT_CHANGE_SELF'] }),

  'get /providers': page('Doctors', 'List doctors', s.Provider),
  'get /providers/:id/schedule': one('Doctors', 'Read working hours', s.Hours, { list: true }),
  'put /providers/:id/schedule': one('Doctors', 'Replace working hours', s.Hours, { list: true, example: { hours: [{ weekday: 1, starts: '09:00', ends: '17:00', slotMinutes: 30 }] } }),
  'get /providers/:id/availability': one('Doctors', 'Find free times', s.Availability, { more: 'Days are the local days of the hospital. Leave, bookings and past times are left out.' }),
  'get /providers/:id/time-off': page('Doctors', 'List leave', s.TimeOff, { more: 'Reception sees the dates without the reason.' }),
  'post /providers/:id/time-off': one('Doctors', 'Add leave', s.TimeOff, { created: true, example: { startsAt: '2030-01-07T00:00:00+05:30', endsAt: '2030-01-09T00:00:00+05:30', reason: 'Training' }, errors: ['HAS_APPOINTMENTS'] }),
  'delete /time-off/:id': one('Doctors', 'Remove leave', null),

  'post /appointments': one('Appointments', 'Book an appointment', s.Appointment, { created: true, more: 'Two bookings for the same time can never both succeed; the database prevents it.', example: { patientId: P, providerId: D, ...TIME, reason: 'Check-up' }, errors: ['NOT_FOUND', ...slot] }),
  'get /appointments': page('Appointments', 'List appointments', s.Appointment, { more: 'Everybody sees only the appointments that they may see.' }),
  'get /appointments/:id': one('Appointments', 'Read an appointment', s.Appointment),
  'post /appointments/:id/status': one('Appointments', 'Check in, cancel, or mark as missed', s.Appointment, { more: 'Check in: reception, nurse. Cancel: reception, patient. Missed: reception. A cancelled time is offered to the waiting list.', example: { status: 'checked_in' }, errors: ['INVALID_TRANSITION', 'TOO_EARLY'] }),
  'post /appointments/:id/reschedule': one('Appointments', 'Move an appointment', s.Appointment, { example: TIME, errors: ['INVALID_TRANSITION', ...slot] }),

  'post /waitlist': one('Waiting list', 'Join the waiting list', s.WaitlistEntry, { created: true, example: { patientId: P, providerId: D, fromDate: '2030-01-07', toDate: '2030-01-11' }, errors: ['NOT_FOUND', 'NOT_A_DOCTOR', 'ALREADY_EXISTS'] }),
  'get /waitlist': page('Waiting list', 'List entries', s.WaitlistEntry),
  'post /waitlist/:id/accept': one('Waiting list', 'Accept an offered time', s.WaitlistEntry, { errors: ['NO_OFFER', 'OFFER_EXPIRED'] }),
  'post /waitlist/:id/decline': one('Waiting list', 'Decline an offered time', s.WaitlistEntry, { more: 'The place in the queue is kept.', errors: ['NO_OFFER'] }),
  'delete /waitlist/:id': one('Waiting list', 'Leave the waiting list', null, { errors: ['INVALID_TRANSITION'] }),

  'post /encounters': one('Visits', 'Start a visit', s.Encounter, { created: true, more: 'The appointment must be checked in.', example: { appointmentId: E }, errors: ['NOT_FOUND', 'NOT_CHECKED_IN', ...care] }),
  'get /encounters/:id': one('Visits', 'Read a visit', s.EncounterWithDiagnoses, { errors: care }),
  'get /patients/:id/encounters': page('Visits', 'List visits of a patient', s.Encounter, { errors: care }),
  'patch /encounters/:id': one('Visits', 'Write notes', s.Encounter, { example: { notes: 'Synthetic note' }, errors: visit }),
  'post /encounters/:id/complete': one('Visits', 'Complete a visit', s.Encounter, { more: 'A completed visit cannot be changed.', errors: visit }),
  'post /encounters/:id/cancel': one('Visits', 'Cancel a visit without records', s.Encounter, { errors: [...visit, 'ENCOUNTER_HAS_RECORDS'] }),
  'post /encounters/:id/diagnoses': one('Visits', 'Add a diagnosis', s.Diagnosis, { created: true, example: { code: 'DEMO-01', description: 'Demo diagnosis', isPrimary: true }, errors: [...visit, 'ALREADY_EXISTS'] }),

  'post /encounters/:id/prescriptions': one('Prescriptions', 'Prescribe', s.Prescription, { created: true, example: { items: [{ medication: 'Demo Medicine A', dose: '1 tablet', frequency: 'once daily', durationDays: 5 }] }, errors: visit }),
  'get /patients/:id/prescriptions': page('Prescriptions', 'List prescriptions of a patient', s.Prescription, { errors: care }),
  'post /prescriptions/:id/cancel': one('Prescriptions', 'Cancel a prescription', s.Prescription, { errors: [...care, 'NOT_YOUR_PRESCRIPTION', 'INVALID_TRANSITION'] }),
  'post /prescriptions/:id/complete': one('Prescriptions', 'Complete a prescription', s.Prescription, { errors: [...care, 'NOT_YOUR_PRESCRIPTION', 'INVALID_TRANSITION'] }),

  'post /encounters/:id/lab-orders': one('Lab', 'Order a test', s.LabOrder, { created: true, example: { testCode: 'DEMO-GLU', testName: 'Demo glucose' }, errors: visit }),
  'get /lab-orders': page('Lab', 'Work list of the lab', s.LabOrder, { more: 'Orders of patients without treatment consent are left out.' }),
  'get /patients/:id/lab-orders': page('Lab', 'List lab work of a patient', s.LabOrder, { errors: care }),
  'post /lab-orders/:id/collect': one('Lab', 'Record that the sample was taken', s.LabOrder, { errors: [...care, 'INVALID_TRANSITION'] }),
  'post /lab-orders/:id/cancel': one('Lab', 'Cancel an order', s.LabOrder, { errors: [...care, 'NOT_YOUR_ORDER', 'INVALID_TRANSITION'] }),
  'post /lab-orders/:id/results': one('Lab', 'Record a result, or correct one', s.LabOrder, { created: true, more: '`labelMrn` is the patient number read from the sample. A result is never changed: send `correctsId` to replace it with a new one.',
    example: { labelMrn: 'BLR-0001', valueNumeric: 95, unit: 'mg/dL', referenceLow: 70, referenceHigh: 100 }, errors: [...care, 'PATIENT_MISMATCH', 'INVALID_TRANSITION', 'INVALID_REFERENCE', 'RULE_VIOLATION', 'ALREADY_EXISTS'] }),

  'post /invoices': one('Billing', 'Create an invoice', s.Invoice, { created: true, more: 'Money is in paise: 50000 is ₹500.', example: { patientId: P, lines: [{ description: 'Consultation', quantity: 1, unitPricePaise: 50000 }] }, errors: ['NOT_FOUND', 'INVALID_REFERENCE'] }),
  'get /invoices/:id': one('Billing', 'Read an invoice', s.Invoice, { more: 'Patients cannot see drafts.' }),
  'get /patients/:id/invoices': page('Billing', 'List invoices of a patient', s.Invoice),
  'post /invoices/:id/issue': one('Billing', 'Issue an invoice', s.Invoice, { errors: ['INVALID_TRANSITION', 'EMPTY_INVOICE'] }),
  'post /invoices/:id/payments': one('Billing', 'Record a payment', s.Invoice, { created: true, more: 'Simulated. No real money moves.', example: { amountPaise: 50000, reference: 'DEMO-RECEIPT-1' }, errors: ['INVALID_TRANSITION', 'OVERPAYMENT', 'ALREADY_EXISTS'] }),

  'get /reports/utilization': one('Reports', 'Use of the doctors’ time', s.Utilization, { errors: [...report, 'PERIOD_TOO_LARGE'] }),
  'get /reports/wait-times': one('Reports', 'Waiting times', s.Waits, { errors: [...report, 'PERIOD_TOO_LARGE'] }),
  'get /reports/lab-turnaround': one('Reports', 'Time until lab results', s.LabTimes, { errors: [...report, 'PERIOD_TOO_LARGE'] }),
  'get /reports/population': one('Reports', 'Age and sex of patients', s.Population, { more: 'Small groups are hidden, so nobody can be recognised.', errors: [...report, 'PERIOD_TOO_LARGE'] }),
  'post /reports/file-check/:kind': one('Reports', 'Check a CSV file', s.FileReport, { more: 'Up to 2 MB. Nothing is saved. Problems name the row and the reason, never the content.', errors: [...report, 'FILE_PROBLEM', 'BODY_TOO_LARGE'] }),

  'post /patients/:id/exchanges': one('FHIR exchange', 'Send records to the other hospital', s.Exchange, { created: true, more: 'Sends Patient, Appointment, Encounter and Observation as a FHIR R4 bundle. The worker delivers it and tries again after a failure.',
    example: { reason: 'Second opinion' }, errors: [...care, 'SHARING_CONSENT_REQUIRED', 'ALREADY_WAITING', 'EXCHANGE_OFF'] }),
  'get /patients/:id/exchanges': page('FHIR exchange', 'List what was sent', s.Exchange, { errors: care }),
  'get /patients/:id/outside-results': one('FHIR exchange', 'Read results of the other hospital', s.OutsideResults, { more: 'Reads FHIR Observations. They are shown and not saved.', errors: [...care, 'SHARING_CONSENT_REQUIRED', 'EXCHANGE_OFF', 'EXCHANGE_BUSY', 'PARTNER_UNAVAILABLE'] }),
  'get /messages': page('Messages', 'List messages', s.Message, { more: 'Without names, addresses or text.', extra: { waiting: s.Waiting } }),
  'post /messages/:id/retry': one('Messages', 'Send a failed message again', s.MessageStatus, { errors: ['INVALID_TRANSITION'] }),

  'post /assistant/questions': one('Assistant', 'Ask about hospital rules', s.AnswerEvent, { more: 'Answers only from approved documents that your role may read, and always with the source. Not for emergencies or medical advice. Question and answer are not stored.', example: { question: 'When can visitors come?' }, errors: ai }),
  'put /assistant/runs/:id/feedback': one('Assistant', 'Say whether an answer was right', null, { example: { helpful: false, comment: 'Old times' } }),
  'post /patients/:id/overview': one('Assistant', 'Prepare an overview of a record', s.OverviewEvent, { more: 'Needs the patient’s consent for AI. Every sentence names the facts behind it.', errors: [...care, 'AI_CONSENT_REQUIRED', ...ai] }),
  'get /documents': page('Assistant', 'List approved documents', s.KnowledgeDocument),
  'get /documents/:id': one('Assistant', 'Read a document', s.DocumentWithText),
  'post /documents': one('Assistant', 'Approve a document', s.KnowledgeDocument, { created: true, example: { title: 'Umbrellas', source: 'Notice N-1', audience: ['patient'], body: '# Umbrellas\n\nUmbrellas are kept at reception for 30 days.' }, errors: ['SAME_DOCUMENT'] }),
  'put /documents/:id': one('Assistant', 'Change a document', s.KnowledgeDocument, { more: 'A new version hides the old passages at once.', example: { title: 'Umbrellas', source: 'Notice N-2', audience: ['patient'], body: '# Umbrellas\n\nUmbrellas are kept at reception for 10 days.' }, errors: ['SAME_DOCUMENT', 'INVALID_TRANSITION'] }),
  'post /documents/:id/withdraw': one('Assistant', 'Withdraw a document', null, { more: 'Deletes its passages and vectors.' }),
  'get /ai/status': one('Assistant', 'Settings, use and complaints', s.AiStatus),
  'patch /ai/settings': one('Assistant', 'Switch off, choose a prompt version, set the limit', s.AiSettings, { more: '`null` for a prompt means the approved version.', example: { enabled: false }, errors: ['UNKNOWN_PROMPT', 'ASSISTANT_UNAVAILABLE'] }),

  'post /agent/runs': one('Appointment helper', 'Ask the helper', s.AgentEvent, { more: 'The helper plans and prepares a change. It never carries it out. Reception must send `patientId`.', example: { request: 'Book Dr Asha next week in the morning' }, errors: ['HELPER_OFF', 'NOT_FOUND', ...ai] }),
  'post /agent/runs/:id/continue': one('Appointment helper', 'Answer the helper, or go on after a stop', s.AgentEvent, { example: { text: 'Another time please' }, errors: ['HELPER_OFF', 'RUN_BUSY', 'RUN_EXPIRED', 'INVALID_TRANSITION', 'TOO_MANY_MESSAGES', ...ai] }),
  'get /agent/runs/latest': one('Appointment helper', 'Read your latest request', s.AgentRun.nullable(), { errors: ['NOT_FOUND'] }),
  'get /agent/runs/:id': one('Appointment helper', 'Read a request', s.AgentRun),
  'post /agent/runs/:id/approve': one('Appointment helper', 'Approve the proposal', s.AgentRun, { more: '**The human approval.** Only the person who asked can do it. Repeating it changes nothing twice. If the time was taken meanwhile, the answer is `needs_input` and nothing was changed.', example: { revision: 1 }, errors: ['HELPER_OFF', 'PROPOSAL_CHANGED', 'RUN_EXPIRED', 'INVALID_TRANSITION'] }),
  'post /agent/runs/:id/undo': one('Appointment helper', 'Undo an approved change', s.AgentRun, { more: 'Possible for 15 minutes, except for a cancellation.', errors: ['CANNOT_UNDO', 'APPOINTMENT_CHANGED', 'TIME_PASSED', 'INVALID_TRANSITION', ...slot] }),
  'post /agent/runs/:id/cancel': one('Appointment helper', 'Stop a request', null, { errors: ['INVALID_TRANSITION'] }),
  'get /ops/status': one('Operations', 'State of the system', s.OpsStatus, { more: 'Alerts, requests of the last hour, queues, use of AI, and backups. No patient data.' }),
  'get /audit-logs': page('Audit', 'Read the audit log', s.AuditEntry),
};
