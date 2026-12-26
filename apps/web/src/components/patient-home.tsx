'use client';
import { useState } from 'react';
import { api, type ApiError } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { clock, dayAndTime, plainDate } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Appointment, Page, WaitlistEntry } from '@/lib/types';
import { AppointmentActions, BookDialog } from './booking';
import { Button, ConfirmButton, Empty, Load, PageHead, Problem, Status, useNotice } from './ui';

export function PatientHome() {
  const { timeZone, patientId } = useMe();
  const [booking, setBooking] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  // Fixed while the page is open; a moving time would load the list again and again.
  const [from] = useState(() => new Date(Date.now() - 12 * 3_600_000).toISOString());
  const list = useApi<Page<Appointment>>(`/appointments?pageSize=50&from=${from}`);
  const waits = useApi<Page<WaitlistEntry>>('/waitlist?pageSize=100');
  return (
    <>
      <PageHead title="Your appointments"><Button kind="main" onClick={() => setBooking(true)}>Book an appointment</Button></PageHead>
      {error && <div className="mb-4"><Problem error={error} /></div>}
      {waits.data?.data.filter((w) => w.status === 'offered').map((w) => <Offer key={w.id} entry={w} />)}
      <Load from={list}>{(l) => {
        const items = l.data.filter((a) => a.status !== 'held' && a.status !== 'cancelled');
        return items.length === 0 ? <Empty>You have no coming appointments.</Empty> : (
          <ul className="border-l-8 border-line">{items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-4 border-b border-rule py-4 pl-5">
              <div><p className="text-lg font-semibold"><time dateTime={a.startsAt}>{dayAndTime(a.startsAt, timeZone)}</time></p><p>{a.providerName}</p>{a.reason && <p className="text-quiet">{a.reason}</p>}<Status value={a.status} /></div>
              <AppointmentActions appointment={a} onError={setError} />
            </li>))}</ul>);
      }}</Load>
      <section className="mt-10"><h2 className="mb-3">Waiting list</h2>
        <Load from={waits}>{(w) => <Waiting items={w.data.filter((x) => x.status === 'waiting')} empty="You are not on a waiting list. You can join one when you book." />}</Load>
      </section>
      {booking && <BookDialog patientId={patientId!} onClose={() => setBooking(false)} />}
    </>
  );
}

export function Offer({ entry: w, forStaff }: { entry: WaitlistEntry; forStaff?: boolean }) {
  const { timeZone } = useMe();
  const notice = useNotice();
  const answer = useAction((verb: 'accept' | 'decline') => api(`/waitlist/${w.id}/${verb}`, { method: 'POST' }),
    (_r, verb) => notice(verb === 'accept' ? 'Appointment booked' : 'Offer declined. The place on the waiting list is kept.'));
  return (
    <section aria-label="Offered appointment" className="mb-6 bg-note px-5 py-4">
      <h2>{forStaff ? `A time is free for ${w.patientName}` : 'A time has become free for you'}</h2>
      <p className="mt-1">{dayAndTime(w.startsAt!, timeZone)} with {w.providerName}. It is kept until {clock(w.offerExpiresAt!, timeZone)}.</p>
      <div className="mt-3 space-y-3"><Problem error={answer.error} />
        <div className="flex gap-2"><Button kind="main" busy={answer.isPending} onClick={() => answer.mutate('accept')}>Accept</Button><Button busy={answer.isPending} onClick={() => answer.mutate('decline')}>Decline</Button></div></div>
    </section>
  );
}

export function Waiting({ items, empty, forStaff }: { items: WaitlistEntry[]; empty: string; forStaff?: boolean }) {
  const notice = useNotice();
  const leave = useAction((id: string) => api(`/waitlist/${id}`, { method: 'DELETE' }), () => notice('Removed from the waiting list'));
  if (!items.length) return <Empty>{empty}</Empty>;
  return <><Problem error={leave.error} />
    <ul className="border-t border-rule">{items.map((w) => (
      <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-rule py-3">
        <p>{forStaff && <strong>{w.patientName}, </strong>}{w.providerName}, {plainDate(w.fromDate)} to {plainDate(w.toDate)}</p>
        <ConfirmButton question="Leave the waiting list?" confirm="Yes, remove" busy={leave.isPending} onConfirm={() => leave.mutate(w.id)}>Remove</ConfirmButton>
      </li>))}</ul></>;
}
