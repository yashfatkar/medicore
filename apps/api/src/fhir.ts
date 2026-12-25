// Translates MediCore records to FHIR R4 and reads FHIR from outside. Pure functions, no network.
import type { Appointment, Bundle, BundleEntry, Encounter, FhirResource, Observation, Patient } from 'fhir/r4.js';
import { z } from 'zod';
import type { Row } from './db.js';

export const FHIR_TYPE = 'application/fhir+json';
/** Tells which hospital gave out a patient number. The same number can exist in two hospitals. */
export const mrnSystem = (hospitalCode: string) => `https://medicore.example.test/ids/${hospitalCode}/mrn`;
const LAB_SYSTEM = 'https://medicore.example.test/lab-tests';

const APPOINTMENT: Record<string, Appointment['status']> = {
  booked: 'booked', checked_in: 'checked-in', in_progress: 'arrived', completed: 'fulfilled', cancelled: 'cancelled', no_show: 'noshow',
};
const ENCOUNTER: Record<string, Encounter['status']> = { open: 'in-progress', completed: 'finished' };
const iso = (d: Date) => d.toISOString();

export interface PatientRecord { patient: Row; appointments: Row[]; encounters: Row[]; results: Row[] }

export function toBundle({ patient: p, appointments, encounters, results }: PatientRecord): Bundle {
  const subject = { reference: `Patient/${p.id}` };
  const patient: Patient = {
    resourceType: 'Patient', id: p.id, identifier: [{ system: mrnSystem(p.hospitalCode), value: p.mrn }],
    name: [{ text: p.fullName }], gender: p.sex, birthDate: p.dateOfBirth, // no phone: the other hospital does not need it
  };
  const all: FhirResource[] = [patient];
  for (const a of appointments) {
    all.push({ resourceType: 'Appointment', id: a.id, status: APPOINTMENT[a.status]!, start: iso(a.startsAt), end: iso(a.endsAt),
      participant: [{ actor: subject, status: 'accepted' }, { actor: { display: a.providerName }, status: 'accepted' }] } satisfies Appointment);
  }
  const sent = new Set(all.map((r) => r.id));
  for (const e of encounters) {
    all.push({ resourceType: 'Encounter', id: e.id, status: ENCOUNTER[e.status]!, subject,
      class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
      period: { start: iso(e.startedAt), ...(e.endedAt && { end: iso(e.endedAt) }) },
      ...(sent.has(e.appointmentId) && { appointment: [{ reference: `Appointment/${e.appointmentId}` }] }) } satisfies Encounter);
    sent.add(e.id);
  }
  for (const r of results) {
    const limit = (value: number | null) => (value === null ? undefined : { value, unit: r.unit as string });
    all.push({ resourceType: 'Observation', id: r.id, status: r.correctsId ? 'corrected' : 'final', subject,
      category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory' }] }],
      code: { coding: [{ system: LAB_SYSTEM, code: r.testCode, display: r.testName }], text: r.testName },
      ...(sent.has(r.encounterId) && { encounter: { reference: `Encounter/${r.encounterId}` } }),
      effectiveDateTime: iso(r.collectedAt ?? r.orderedAt), issued: iso(r.resultedAt),
      ...(r.valueNumeric === null ? { valueString: r.valueText } : { valueQuantity: { value: r.valueNumeric, unit: r.unit } }),
      ...((r.referenceLow !== null || r.referenceHigh !== null) && { referenceRange: [{ low: limit(r.referenceLow), high: limit(r.referenceHigh) }] }) } satisfies Observation);
  }
  // PUT with our own ids: sending the same record again updates it and never creates a second copy.
  const entry = all.map((resource): BundleEntry => ({ fullUrl: `https://medicore.example.test/fhir/${resource.resourceType}/${resource.id}`,
    resource, request: { method: 'PUT', url: `${resource.resourceType}/${resource.id}` } }));
  return { resourceType: 'Bundle', type: 'transaction', entry };
}

export const countTypes = (b: Bundle) => (b.entry ?? []).reduce<Record<string, number>>((n, e) => {
  const t = e.resource!.resourceType;
  return { ...n, [t]: (n[t] ?? 0) + 1 };
}, {});

const transactionAnswer = z.object({ resourceType: z.literal('Bundle'), type: z.literal('transaction-response'),
  entry: z.array(z.object({ response: z.object({ status: z.string() }) })).default([]) });
/** "200 OK" is not enough: every single resource must be confirmed. */
export function allSaved(answer: unknown, expected: number): boolean {
  const r = transactionAnswer.safeParse(answer);
  return r.success && r.data.entry.length === expected && r.data.entry.every((e) => /^2\d\d/.test(e.response.status));
}

const text = z.string().trim().min(1).max(300);
const quantity = z.object({ value: z.number(), unit: z.string().max(40).optional() });
const outside = z.object({
  resourceType: z.literal('Observation'), id: text, status: z.enum(['final', 'amended', 'corrected']),
  subject: z.object({ identifier: z.object({ system: z.string(), value: z.string() }) }),
  code: z.object({ text: text.optional(), coding: z.array(z.object({ display: text.optional(), code: text.optional() })).optional() }),
  effectiveDateTime: z.string().refine((d) => !Number.isNaN(Date.parse(d))),
  performer: z.array(z.object({ display: text.optional() })).optional(),
  valueQuantity: quantity.optional(), valueString: text.optional(),
  referenceRange: z.array(z.object({ low: quantity.optional(), high: quantity.optional() })).optional(),
});
export interface OutsideResult { id: string; name: string; value: string; range: string | null; at: string; from: string | null }

/** Reads results from another hospital. Data from outside is not trusted: anything unclear or about another patient is left out. */
export function readOutside(answer: unknown, system: string, mrn: string): { results: OutsideResult[]; leftOut: number } | null {
  const bundle = z.object({ resourceType: z.literal('Bundle'), type: z.literal('searchset'), entry: z.array(z.object({ resource: z.unknown() })).max(200).default([]) }).safeParse(answer);
  if (!bundle.success) return null;
  const results: OutsideResult[] = [];
  for (const { resource } of bundle.data.entry) {
    const r = outside.safeParse(resource);
    if (!r.success) continue;
    const o = r.data, who = o.subject.identifier, name = o.code.text ?? o.code.coding?.[0]?.display;
    if (who.system !== system || who.value !== mrn || !name) continue;
    const show = (q?: z.output<typeof quantity>) => (q ? `${q.value}${q.unit ? ` ${q.unit}` : ''}` : undefined);
    const value = show(o.valueQuantity) ?? o.valueString;
    if (!value) continue;
    const range = o.referenceRange?.[0];
    results.push({ id: o.id, name, value, at: new Date(o.effectiveDateTime).toISOString(), from: o.performer?.[0]?.display ?? null,
      range: range ? [show(range.low), show(range.high)].filter(Boolean).join(' to ') || null : null });
  }
  results.sort((a, b) => b.at.localeCompare(a.at));
  return { results, leftOut: bundle.data.entry.length - results.length };
}
