'use client';
import { useState } from 'react';
import { api, idempotencyKeys } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { day, dayAndTime } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { One, Page } from '@/lib/types';
import { Button, Dialog, Empty, Input, Load, Pager, Problem, Status, useNotice } from './ui';

interface Exchange { id: string; status: string; reason: string; note: string | null; sentCounts: Record<string, number> | null; createdAt: string; finishedAt: string | null; requestedBy: string }
interface Outside { results: { id: string; name: string; value: string; range: string | null; at: string; from: string | null }[]; leftOut: number }

const KINDS: Record<string, [string, string]> = { Appointment: ['appointment', 'appointments'], Encounter: ['visit', 'visits'], Observation: ['lab result', 'lab results'] };
const contents = (counts: Record<string, number>) => {
  const parts = Object.entries(KINDS).filter(([k]) => counts[k]).map(([k, [one, many]]) => `${counts[k]} ${counts[k] === 1 ? one : many}`);
  return ['name, birth date, sex and patient number', ...parts].join(', ');
};
const why = (x: Exchange) => (x.status === 'skipped' ? 'Not sent, because the consent to share was withdrawn.' : x.status === 'failed' ? 'The other hospital could not be reached or refused the records. Send them again.'
  : x.status === 'sent' ? null : x.note ? 'The other hospital does not answer. MediCore keeps trying.' : 'Will be sent in a moment.');

export function ExchangeList({ patientId }: { patientId: string }) {
  const { timeZone } = useMe();
  const [page, setPage] = useState(1);
  const list = useApi<Page<Exchange>>(`/patients/${patientId}/exchanges?pageSize=5&page=${page}`);
  return <Load from={list}>{(l) => l.data.length === 0 ? <Empty>No records were sent to another hospital.</Empty> : <>
    <ul className="border-t border-rule">{l.data.map((x) => (
      <li key={x.id} className="border-b border-rule py-3"><p className="flex flex-wrap items-baseline gap-x-4"><strong>{dayAndTime(x.createdAt, timeZone)}</strong><span>{x.requestedBy}</span><Status value={x.status === 'skipped' ? 'not_sent' : x.status} /></p>
        <p>Reason: {x.reason}</p>{x.sentCounts && <p className="text-quiet">Sent: {contents(x.sentCounts)}</p>}{why(x) && <p className="text-quiet">{why(x)}</p>}</li>))}</ul>
    <Pager page={page} info={l.page} onChange={setPage} />
  </>}</Load>;
}

/** For doctors and nurses on the page of a patient. */
export function Sharing({ patientId }: { patientId: string }) {
  const { role, timeZone } = useMe();
  const [sending, setSending] = useState(false);
  const outside = useAction(() => api<One<Outside>>(`/patients/${patientId}/outside-results`));
  const found = outside.data?.data;
  return (
    <section className="mt-9"><h2 className="mb-1">Other hospitals</h2>
      <p className="mb-4 text-quiet">Both ways need the patient’s consent to share.</p>
      <div className="mb-5 flex flex-wrap gap-2">
        {role === 'doctor' && <Button onClick={() => setSending(true)}>Send records</Button>}
        <Button busy={outside.isPending} onClick={() => outside.mutate()}>Look for results elsewhere</Button>
      </div>
      <Problem error={outside.error} />
      {found && <div className="mb-6"><h3 className="mb-2">Results from other hospitals</h3>
        <p className="mb-2 text-quiet">MediCore has not checked these results and does not save them.{found.leftOut > 0 && ` ${found.leftOut} could not be read safely and ${found.leftOut === 1 ? 'is' : 'are'} not shown.`}</p>
        {found.results.length === 0 ? <Empty>The other hospital has no results for this patient.</Empty> : <ul className="border-t border-rule">{found.results.map((r) => (
          <li key={r.id} className="border-b border-rule py-3"><strong>{r.name}: {r.value}</strong>{r.range && <span className="text-quiet"> (range {r.range})</span>}<p className="text-quiet">{day(r.at, timeZone)}, {r.from ?? 'hospital not named'}</p></li>))}</ul>}</div>}
      <h3 className="mb-2">Sent from here</h3><ExchangeList patientId={patientId} />
      {sending && <SendDialog patientId={patientId} onClose={() => setSending(false)} />}
    </section>
  );
}

function SendDialog({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const notice = useNotice();
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [keyFor] = useState(idempotencyKeys);
  const short = reason.trim().length < 3;
  const send = useAction(() => { const body = { reason: reason.trim() }; return api(`/patients/${patientId}/exchanges`, { method: 'POST', body, idempotencyKey: keyFor(body) }); },
    () => { notice('The records will be sent in a moment'); onClose(); });
  return (
    <Dialog title="Send records to the partner hospital" onClose={onClose}>
      <form noValidate className="space-y-5" onSubmit={(e) => { e.preventDefault(); setChecked(true); if (!short) send.mutate(); }}>
        <p>This sends the name, birth date, sex and patient number, and the appointments, visits and valid lab results of the last 12 months. Notes, diagnoses, prescriptions and bills are not sent.</p>
        <Input label="Why does the other hospital need them?" hint="The patient can read this." maxLength={300} value={reason} error={checked && short ? 'Write a reason' : undefined} onChange={(e) => setReason(e.target.value)} />
        <Problem error={send.error} />
        <Button type="submit" kind="main" busy={send.isPending}>Send records</Button>
      </form>
    </Dialog>
  );
}
