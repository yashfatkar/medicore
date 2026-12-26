// The answers of the API. Tests compare every real answer with these shapes, and an extra field is an error.
import { z } from 'zod';

const id = z.uuid(), when = z.iso.datetime(), day = z.iso.date(), text = z.string(), count = z.number().int().min(0);
const names = z.registry<{ id: string }>();
/** Gives a shape a name in the documentation. */
const named = <S extends z.ZodType>(name: string, s: S): S => { names.add(s, { id: name }); return s; };
/** Shapes that are used only inside others. */
export const inner: z.ZodType[] = [];
const inside = <S extends z.ZodType>(name: string, s: S): S => { inner.push(s); return named(name, s); };
export { names };
const Role = z.enum(['patient', 'receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'administrator']);
const Scope = z.enum(['treatment', 'data_sharing', 'notifications', 'ai_assistance']);

export const Problem = named('Problem', z.strictObject({ error: z.strictObject({ code: text, message: text, details: z.unknown().optional(), requestId: text }) }));
export const Token = named('Token', z.strictObject({ accessToken: text, expiresIn: count.describe('Seconds') }));
export const Me = named('Me', z.strictObject({ email: text, hospital: text, timeZone: text, roles: z.array(Role), staffId: id.nullable(), patientId: id.nullable() }));
export const Patient = named('Patient', z.strictObject({ id, mrn: text.describe('Patient number'), fullName: text, dateOfBirth: day, sex: z.enum(['female', 'male', 'other', 'unknown']), phone: text.nullable(), createdAt: when }));
export const Consent = named('Consent', z.strictObject({ id, scope: Scope, grantedAt: when, expiresAt: when.nullable(), revokedAt: when.nullable(), active: z.boolean() }));
export const NewConsent = named('NewConsent', z.strictObject({ id, scope: Scope, grantedAt: when, expiresAt: when.nullable() }));
export const Department = named('Department', z.strictObject({ id, name: text }));
export const Staff = named('Staff', z.strictObject({ id, fullName: text, email: text, isActive: z.boolean(), department: text.nullable(), roles: z.array(Role) }));
export const NewStaff = named('NewStaff', z.strictObject({ id, fullName: text, email: text, role: Role }));
export const StaffStatus = named('StaffStatus', z.strictObject({ id, isActive: z.boolean() }));
export const Provider = named('Provider', z.strictObject({ id, fullName: text, department: text.nullable() }));
export const Hours = named('Hours', z.strictObject({ weekday: z.number().int().min(0).max(6).describe('0 is Sunday'), starts: text, ends: text, slotMinutes: count }));
export const Availability = named('Availability', z.strictObject({ timeZone: text, slots: z.array(z.strictObject({ startsAt: when, endsAt: when, localStart: text })) }));
export const TimeOff = named('TimeOff', z.strictObject({ id, startsAt: when, endsAt: when, reason: text.nullable().optional().describe('Only for administrators') }));
export const AppointmentStatus = z.enum(['held', 'booked', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show']);
export const Appointment = named('Appointment', z.strictObject({ id, patientId: id, patientName: text, providerId: id, providerName: text, startsAt: when, endsAt: when, status: AppointmentStatus, reason: text.nullable() }));
export const WaitlistEntry = named('WaitlistEntry', z.strictObject({ id, patientId: id, patientName: text, providerId: id, providerName: text, fromDate: day, toDate: day, status: z.enum(['waiting', 'offered', 'booked', 'cancelled']),
  offerExpiresAt: when.nullable(), appointmentId: id.nullable(), startsAt: when.nullable(), endsAt: when.nullable(), createdAt: when }));
export const Diagnosis = named('Diagnosis', z.strictObject({ id, code: text, description: text, isPrimary: z.boolean() }));
const encounter = { id, patientId: id, providerId: id, providerName: text, appointmentId: id.nullable(), status: z.enum(['open', 'completed', 'cancelled']), notes: text.nullable(), startedAt: when, endedAt: when.nullable() };
export const Encounter = named('Encounter', z.strictObject(encounter));
export const EncounterWithDiagnoses = named('EncounterWithDiagnoses', z.strictObject({ ...encounter, diagnoses: z.array(Diagnosis) }));
export const Prescription = named('Prescription', z.strictObject({ id, encounterId: id, status: z.enum(['draft', 'active', 'completed', 'cancelled']), createdAt: when, prescribedBy: text,
  items: z.array(z.strictObject({ medication: text, dose: text, frequency: text, durationDays: count })) }));
export const LabOrder = named('LabOrder', z.strictObject({ id, patientId: id, patientName: text, encounterId: id, testCode: text, testName: text, status: z.enum(['ordered', 'collected', 'resulted', 'cancelled']), orderedAt: when, collectedAt: when.nullable(),
  results: z.array(z.strictObject({ id, valueNumeric: z.number().nullable(), valueText: text.nullable(), unit: text.nullable(), referenceLow: z.number().nullable(), referenceHigh: z.number().nullable(), correctsId: id.nullable().describe('The older result that this one replaces'), resultedAt: z.iso.datetime({ offset: true }) })) }));
export const Invoice = named('Invoice', z.strictObject({ id, patientId: id, encounterId: id.nullable(), number: text, status: z.enum(['draft', 'issued', 'paid', 'void']), currency: text, issuedAt: when.nullable(), createdAt: when,
  lines: z.array(z.strictObject({ description: text, quantity: count, unitPricePaise: count, totalPaise: count })), totalPaise: count, paidPaise: count }));
export const Exchange = named('Exchange', z.strictObject({ id, status: z.enum(['queued', 'sending', 'sent', 'failed', 'skipped']), reason: text, note: text.nullable(), sentCounts: z.record(text, count).nullable().describe('FHIR resources by type'), createdAt: when, finishedAt: when.nullable(), requestedBy: text }));
export const OutsideResults = named('OutsideResults', z.strictObject({ results: z.array(z.strictObject({ id: text, name: text, value: text, at: text.nullable(), from: text.nullable(), range: text.nullable() })), leftOut: count.describe('Results that could not be read safely') }));
export const Message = named('Message', z.strictObject({ id, kind: text, channel: text, status: z.enum(['queued', 'sending', 'sent', 'delivered', 'failed', 'skipped']), attempts: count, note: text.nullable(), createdAt: when, nextAttemptAt: when.nullable(), finishedAt: when.nullable() }));
export const MessageStatus = named('MessageStatus', z.strictObject({ id, status: text }));
export const Waiting = z.strictObject({ count, oldest: when.nullable() });
export const AuditEntry = named('AuditEntry', z.strictObject({ id: count, createdAt: when, actor: text.nullable(), action: text, entityId: id.nullable(), patientId: id.nullable(), outcome: z.enum(['allowed', 'denied', 'failed']), reason: text.nullable(), requestId: text.nullable(), metadata: z.record(text, z.unknown()) }));

const Quality = inside('DataQuality', z.strictObject({ received: count, used: count, excluded: z.record(text, count) }));
const spread = { count, median: z.number(), p90: z.number(), longest: z.number() };
const Spread = inside('Spread', z.strictObject(spread)), Group = inside('SpreadOfGroup', z.strictObject({ ...spread, name: text }));
const Cell = z.strictObject({ name: text, count: count.nullable(), hidden: z.boolean().describe('Too few people to show a number') });
export const Utilization = named('UtilizationReport', z.strictObject({ doctors: z.array(z.strictObject({ name: text, availableMinutes: count, usedMinutes: count, noShowMinutes: count, usedPercent: z.number().nullable() })), availableMinutes: count, usedMinutes: count, usedPercent: z.number().nullable(), noShowPercent: z.number().nullable(), dataQuality: Quality }));
export const Waits = named('WaitTimesReport', z.strictObject({ minutes: Spread.nullable(), groups: z.array(Group), dataQuality: Quality }));
export const LabTimes = named('LabTurnaroundReport', z.strictObject({ hours: Spread.nullable(), groups: z.array(Group), collectionHours: Spread.nullable(), waiting: count, dataQuality: Quality }));
export const Population = named('PopulationReport', z.strictObject({ total: count.nullable(), ages: z.array(Cell), sexes: z.array(Cell), smallestGroup: count, dataQuality: Quality }));
export const FileReport = named('FileReport', z.strictObject({ dataQuality: Quality, issues: z.array(z.strictObject({ row: count, column: text, reason: text })), issuesShown: count }));

const document = { id, title: text, source: text, audience: z.array(Role), version: count, status: z.enum(['approved', 'withdrawn']), retainUntil: day.nullable(), updatedAt: when, indexNote: text.nullable(), approvedBy: text.nullable(), ready: z.boolean(), passages: count, flagged: count };
export const KnowledgeDocument = named('Document', z.strictObject(document));
export const DocumentWithText = named('DocumentWithText', z.strictObject({ ...document, body: text, flaggedPassages: z.array(z.strictObject({ heading: text, text })) }));
export const AiStatus = named('AiStatus', z.strictObject({
  settings: z.strictObject({ enabled: z.boolean(), agentEnabled: z.boolean(), answerPrompt: text.nullable(), summaryPrompt: text.nullable(), agentPrompt: text.nullable(), dailyTokens: count, usedToday: count }),
  service: z.strictObject({ ready: z.boolean(), provider: text, chatModel: text, embedModel: text, prompts: z.array(z.strictObject({ task: text, version: text, approved: z.boolean() })) }).nullable(),
  stats: z.strictObject({ total: count, answered: count, notFound: count, refused: count, sourcesOnly: count, failed: count, cancelled: count, medianMs: count.nullable(), p90Ms: count.nullable(), helpful: count, notHelpful: count }),
  helper: z.strictObject({ total: count, approved: count, undone: count, dropped: count, notPossible: count, fromMcp: count }),
  comments: z.array(z.strictObject({ id, comment: text.nullable(), createdAt: when, kind: text, prompt: text.nullable(), requestId: text.nullable() })), documentsWaiting: count,
}));
export const AiSettings = named('AiSettings', z.strictObject({ enabled: z.boolean(), agentEnabled: z.boolean(), answerPrompt: text.nullable(), summaryPrompt: text.nullable(), agentPrompt: text.nullable(), dailyTokens: count }).partial());

const Source = inside('Source', z.strictObject({ documentId: id, title: text, source: text, version: count, heading: text, text }));
export const AnswerEvent = named('AnswerEvent', z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('step'), step: text }), z.strictObject({ type: z.literal('sources'), sources: z.array(Source) }),
  z.strictObject({ type: z.literal('answer'), runId: id, outcome: z.enum(['answered', 'not_found', 'refused', 'sources_only']), reason: z.enum(['emergency', 'crisis', 'medical', 'records', 'instructions']).optional(), text, sources: z.array(Source) }),
]));
export const OverviewEvent = named('OverviewEvent', z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('facts'), facts: z.array(text) }),
  z.strictObject({ type: z.literal('overview'), runId: id, outcome: z.enum(['answered', 'not_found', 'sources_only']), sentences: z.array(z.strictObject({ text, facts: z.array(count) })), leftOut: count }),
]));
export const AgentRun = named('AgentRun', z.strictObject({
  id, patientId: id, source: z.enum(['web', 'mcp']), status: z.enum(['working', 'needs_input', 'waiting_approval', 'done', 'undone', 'cancelled', 'expired', 'escalated', 'refused']), reason: text.nullable(),
  revision: count.describe('Send this number with the approval'),
  proposal: z.strictObject({ tool: z.enum(['book_appointment', 'move_appointment', 'cancel_appointment', 'join_waiting_list']), canUndo: z.boolean(), doctorName: text, startsAt: when.optional(), endsAt: when.optional(), oldStartsAt: when.optional(), fromDate: day.optional(), toDate: day.optional() }).nullable(),
  messages: z.array(text), expiresAt: when, steps: z.array(z.strictObject({ kind: z.enum(['model', 'tool', 'person']), name: text, outcome: text, ms: count, createdAt: when })),
  choices: z.array(z.strictObject({ ref: text, doctor: text, department: text.nullable(), startsAt: when.nullable() })), undoUntil: when.nullable(),
}));
export const AgentEvent = named('AgentEvent', z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('started'), id }), z.strictObject({ type: z.literal('step'), tool: text, ok: z.boolean() }), z.strictObject({ type: z.literal('run'), run: AgentRun }),
]));
export const OpsStatus = named('OpsStatus', z.strictObject({
  alerts: z.array(z.strictObject({ id, rule: text, level: z.enum(['warning', 'critical']), value: z.number(), threshold: z.number(), action: text.nullable(), openedAt: when, lastSeenAt: when, resolvedAt: when.nullable(), wholeSystem: z.boolean(), person: text.nullable() })),
  requests: z.array(z.strictObject({ area: text, requests: count, errors: count, averageMs: count, slowestMs: count })),
  queues: z.array(z.strictObject({ name: z.enum(['messages', 'exchanges', 'approvals']), waiting: count, oldest: when.nullable() })),
  ai: z.strictObject({ uses: count, fallbacks: count, failed: count, foundNothing: count, medianMs: count.nullable(), p90Ms: count.nullable(), tokens: count }),
  tools: z.array(z.strictObject({ name: text, used: count, failed: count })),
  backups: z.strictObject({ lastBackup: when.nullable(), lastRestoreCheck: when.nullable() }),
}));
export const Page = z.strictObject({ page: count, pageSize: count, hasMore: z.boolean() });
