'use client';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { day } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Encounter, LabOrder, LabResult, Page, Prescription } from '@/lib/types';
import { Overview } from './overview';
import { ConfirmButton, Empty, Load, Pager, Problem, Status, useNotice } from './ui';

const Section = ({ title, children }: { title: string; children: ReactNode }) => <section className="mt-9"><h2 className="mb-3">{title}</h2>{children}</section>;

export function Visits({ patientId }: { patientId: string }) {
  const { timeZone } = useMe();
  const [page, setPage] = useState(1);
  const list = useApi<Page<Encounter>>(`/patients/${patientId}/encounters?pageSize=10&page=${page}`);
  return <Section title="Visits"><Load from={list}>{(l) => l.data.length === 0 ? <Empty>No visits yet.</Empty> : <>
    <ul className="border-t border-rule">{l.data.map((v) => (
      <li key={v.id} className="flex flex-wrap items-baseline gap-x-5 gap-y-1 border-b border-rule py-3">
        <Link className="link" href={`/visits/${v.id}`}>{day(v.startedAt, timeZone)}</Link>
        <span>{v.providerName}</span><Status value={v.status} />
      </li>))}</ul>
    <Pager page={page} info={l.page} onChange={setPage} />
  </>}</Load></Section>;
}

export function PrescriptionList({ items }: { items: Prescription[] }) {
  const { role, timeZone } = useMe();
  const notice = useNotice();
  const end = useAction(({ id, verb }: { id: string; verb: 'cancel' | 'complete' }) => api(`/prescriptions/${id}/${verb}`, { method: 'POST' }),
    (_r, v) => notice(v.verb === 'cancel' ? 'Prescription cancelled' : 'Prescription marked as completed'));
  if (!items.length) return <Empty>No prescriptions.</Empty>;
  return <>
    <Problem error={end.error} />
    <ul className="border-t border-rule">{items.map((r) => (
      <li key={r.id} className="border-b border-rule py-3">
        <p className="mb-1 flex flex-wrap items-baseline gap-x-4"><span className="text-quiet">{day(r.createdAt, timeZone)}, {r.prescribedBy}</span><Status value={r.status} /></p>
        <ul>{r.items.map((i) => <li key={i.medication}><strong>{i.medication}</strong>, {i.dose}, {i.frequency}, for {i.durationDays} {i.durationDays === 1 ? 'day' : 'days'}</li>)}</ul>
        {role === 'doctor' && r.status === 'active' && <div className="mt-2 flex flex-wrap gap-2">
          <ConfirmButton question="Stop this prescription?" confirm="Yes, cancel it" busy={end.isPending} onConfirm={() => end.mutate({ id: r.id, verb: 'cancel' })}>Cancel prescription</ConfirmButton>
        </div>}
      </li>))}</ul>
  </>;
}
export function Prescriptions({ patientId }: { patientId: string }) {
  const [page, setPage] = useState(1);
  const list = useApi<Page<Prescription>>(`/patients/${patientId}/prescriptions?pageSize=10&page=${page}`);
  return <Section title="Prescriptions"><Load from={list}>{(l) => <><PrescriptionList items={l.data} /><Pager page={page} info={l.page} onChange={setPage} /></>}</Load></Section>;
}

/** States only whether the number is inside the range that the lab supplied. It gives no medical opinion. */
export function rangeNote(r: LabResult) {
  if (r.valueNumeric === null) return null;
  if (r.referenceLow !== null && r.valueNumeric < r.referenceLow) return 'Below the range';
  if (r.referenceHigh !== null && r.valueNumeric > r.referenceHigh) return 'Above the range';
  return r.referenceLow !== null || r.referenceHigh !== null ? 'Within the range' : null;
}
export function ResultLine({ r, replaced }: { r: LabResult; replaced?: boolean }) {
  const { timeZone } = useMe();
  const note = rangeNote(r);
  const range = r.referenceLow !== null && r.referenceHigh !== null ? `${r.referenceLow} to ${r.referenceHigh}` : r.referenceLow !== null ? `${r.referenceLow} or more` : r.referenceHigh !== null ? `${r.referenceHigh} or less` : null;
  return (
    <p className={`figures ${replaced ? 'text-quiet' : ''}`}>
      <strong className={replaced ? 'line-through' : 'text-lg'}>{r.valueNumeric ?? r.valueText}{r.unit && ` ${r.unit}`}</strong>
      {range && <span className="text-quiet"> (range {range}{r.unit && ` ${r.unit}`})</span>}
      {note && !replaced && <span className={note === 'Within the range' ? '' : 'font-semibold text-stop'}> {note}</span>}
      <span className="text-quiet"> {replaced ? 'Replaced by a correction' : r.correctsId ? `Corrected ${day(r.resultedAt, timeZone)}` : day(r.resultedAt, timeZone)}</span>
    </p>
  );
}
export function Results({ results }: { results: LabResult[] }) {
  const replaced = new Set(results.map((r) => r.correctsId));
  return <>{[...results].reverse().map((r) => <ResultLine key={r.id} r={r} replaced={replaced.has(r.id)} />)}</>;
}
export function LabList({ items }: { items: LabOrder[] }) {
  const { role, timeZone } = useMe();
  const notice = useNotice();
  const cancel = useAction((id: string) => api(`/lab-orders/${id}/cancel`, { method: 'POST' }), () => notice('Lab order cancelled'));
  if (!items.length) return <Empty>No lab orders.</Empty>;
  return <>
    <Problem error={cancel.error} />
    <ul className="border-t border-rule">{items.map((o) => (
      <li key={o.id} className="border-b border-rule py-3">
        <p className="flex flex-wrap items-baseline gap-x-4"><strong>{o.testName}</strong><span className="text-quiet">ordered {day(o.orderedAt, timeZone)}</span><Status value={o.status} /></p>
        <Results results={o.results} />
        {role === 'doctor' && (o.status === 'ordered' || o.status === 'collected') &&
          <div className="mt-2"><ConfirmButton question="Cancel this lab order?" confirm="Yes, cancel it" busy={cancel.isPending} onConfirm={() => cancel.mutate(o.id)}>Cancel order</ConfirmButton></div>}
      </li>))}</ul>
  </>;
}
export function LabWork({ patientId }: { patientId: string }) {
  const [page, setPage] = useState(1);
  const list = useApi<Page<LabOrder>>(`/patients/${patientId}/lab-orders?pageSize=10&page=${page}`);
  return <Section title="Lab work"><Load from={list}>{(l) => <><LabList items={l.data} /><Pager page={page} info={l.page} onChange={setPage} /></>}</Load></Section>;
}
export function ClinicalRecord({ patientId, after }: { patientId: string; after?: ReactNode }) {
  const { role } = useMe();
  // One request decides about consent, so a closed record shows one message and not three.
  const gate = useApi<Page<Encounter>>(`/patients/${patientId}/encounters?pageSize=10&page=1`);
  return <Load from={gate}>{() => <>{(role === 'doctor' || role === 'nurse') && <Overview patientId={patientId} />}<Visits patientId={patientId} /><Prescriptions patientId={patientId} /><LabWork patientId={patientId} />{after}</>}</Load>;
}
