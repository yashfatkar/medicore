'use client';
import { useState } from 'react';
import { api, idempotencyKeys, type ApiError } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { addDays, clock, dayAndTime, shortDate, todayIn } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Appointment, One, Page, Provider, Slot } from '@/lib/types';
import { Button, ConfirmButton, Dialog, Empty, Input, Load, Problem, Select, useNotice } from './ui';

export const useProviders = () => useApi<Page<Provider>>('/providers?pageSize=100');

function SlotPicker({ providerId, value, onPick, from, setFrom }: { providerId: string; value: Slot | null; onPick: (s: Slot | null) => void; from: string; setFrom: (d: string) => void }) {
  const { timeZone } = useMe();
  const today = todayIn(timeZone);
  const slots = useApi<One<{ timeZone: string; slots: Slot[] }>>(`/providers/${providerId}/availability?from=${from}&days=7`);
  const go = (days: number) => { onPick(null); setFrom(addDays(from, days)); };
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Button disabled={from <= today} onClick={() => go(-7)}>Earlier</Button>
        <p className="font-semibold">{shortDate(from)} to {shortDate(addDays(from, 6))}</p>
        <Button onClick={() => go(7)}>Later</Button>
      </div>
      <Load from={slots}>{({ data }) => {
        const days = Map.groupBy(data.slots, (s) => s.localStart.slice(0, 10));
        if (!days.size) return <Empty>No free times in this week. Look at a later week, or join the waiting list.</Empty>;
        return (
          <div className="max-h-72 space-y-3 overflow-y-auto border-y border-rule py-3">
            {[...days].map(([d, list]) => (
              <fieldset key={d}>
                <legend className="mb-1 font-semibold">{shortDate(d)}</legend>
                <div className="flex flex-wrap gap-2">
                  {list.map((s) => {
                    const on = value?.startsAt === s.startsAt;
                    return <button key={s.startsAt} type="button" aria-pressed={on} onClick={() => onPick(s)}
                      className={`figures min-h-10 rounded-sm border px-3 font-semibold ${on ? 'border-line bg-line text-white' : 'border-field hover:bg-floor'}`}>{s.localStart.slice(11)}</button>;
                  })}
                </div>
              </fieldset>
            ))}
          </div>
        );
      }}</Load>
    </div>
  );
}

export function BookDialog({ patientId, patientName, onClose }: { patientId: string; patientName?: string; onClose: () => void }) {
  const { timeZone } = useMe();
  const notice = useNotice();
  const providers = useProviders();
  const [providerId, setProvider] = useState('');
  const [from, setFrom] = useState(() => todayIn(timeZone));
  const [slot, setSlot] = useState<Slot | null>(null);
  const [reason, setReason] = useState('');
  const [keyFor] = useState(idempotencyKeys);
  const book = useAction(() => {
    const body = { patientId, providerId, startsAt: slot!.startsAt, endsAt: slot!.endsAt, ...(reason.trim() && { reason: reason.trim() }) };
    return api('/appointments', { method: 'POST', body, idempotencyKey: keyFor(body) });
  }, () => { notice('Appointment booked'); onClose(); });
  const wait = useAction(() => api('/waitlist', { method: 'POST', body: { patientId, providerId, fromDate: from, toDate: addDays(from, 6) } }),
    () => { notice('Added to the waiting list'); onClose(); });

  return (
    <Dialog title={patientName ? `Book for ${patientName}` : 'Book an appointment'} onClose={onClose}>
      <Load from={providers}>{({ data }) => (
        <div className="space-y-5">
          <Select label="Doctor" value={providerId} onChange={(e) => { setProvider(e.target.value); setSlot(null); book.reset(); }}>
            <option value="">Choose a doctor</option>
            {data.map((p) => <option key={p.id} value={p.id}>{p.fullName}{p.department ? `, ${p.department}` : ''}</option>)}
          </Select>
          {providerId && <>
            <SlotPicker {...{ providerId, from, setFrom }} value={slot} onPick={(s) => { setSlot(s); book.reset(); }} />
            <Input label="Reason for the visit (optional)" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            <Problem error={book.error ?? wait.error} />
            <div className="flex flex-wrap items-center gap-3">
              <Button kind="main" disabled={!slot} busy={book.isPending} onClick={() => book.mutate()}>
                {slot ? `Book ${dayAndTime(slot.startsAt, timeZone)}` : 'Choose a time to book'}
              </Button>
              <Button busy={wait.isPending} onClick={() => wait.mutate()}>Join the waiting list for this week</Button>
            </div>
          </>}
        </div>
      )}</Load>
    </Dialog>
  );
}

export function MoveDialog({ appointment, onClose }: { appointment: Appointment; onClose: () => void }) {
  const { timeZone } = useMe();
  const notice = useNotice();
  const today = todayIn(timeZone);
  const [from, setFrom] = useState(() => { const d = todayIn(timeZone, new Date(appointment.startsAt)); return d < today ? today : d; });
  const [slot, setSlot] = useState<Slot | null>(null);
  const move = useAction(() => api(`/appointments/${appointment.id}/reschedule`, { method: 'POST', body: { startsAt: slot!.startsAt, endsAt: slot!.endsAt } }),
    () => { notice('Appointment moved'); onClose(); });
  return (
    <Dialog title="Move appointment" onClose={onClose}>
      <p className="mb-4">{appointment.patientName} with {appointment.providerName}, now {dayAndTime(appointment.startsAt, timeZone)}</p>
      <SlotPicker providerId={appointment.providerId} {...{ from, setFrom }} value={slot} onPick={(s) => { setSlot(s); move.reset(); }} />
      <div className="mt-5 space-y-4">
        <Problem error={move.error} />
        <Button kind="main" disabled={!slot} busy={move.isPending} onClick={() => move.mutate()}>{slot ? `Move to ${clock(slot.startsAt, timeZone)}, ${shortDate(slot.localStart.slice(0, 10))}` : 'Choose a new time'}</Button>
      </div>
    </Dialog>
  );
}

/** What this person may do with this appointment now. The API decides in the end. */
export function AppointmentActions({ appointment: a, onError }: { appointment: Appointment; onError: (e: ApiError | null) => void }) {
  const { role } = useMe();
  const notice = useNotice();
  const [moving, setMoving] = useState(false);
  const change = useAction((status: 'checked_in' | 'cancelled' | 'no_show') => {
    onError(null);
    return api(`/appointments/${a.id}/status`, { method: 'POST', body: { status } }).catch((e) => { onError(e); throw e; });
  }, (_r, status) => notice({ checked_in: 'Patient checked in', cancelled: 'Appointment cancelled', no_show: 'Marked as did not come' }[status]));
  const desk = role === 'receptionist';
  const own = role === 'patient';
  const started = new Date(a.startsAt) <= new Date();
  if (!desk && !own && role !== 'nurse') return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {a.status === 'booked' && !own && <Button kind="main" busy={change.isPending} onClick={() => change.mutate('checked_in')}>Check in</Button>}
      {a.status === 'booked' && (desk || own) && <Button onClick={() => setMoving(true)}>Move</Button>}
      {a.status === 'booked' && desk && started && <Button busy={change.isPending} onClick={() => change.mutate('no_show')}>Did not come</Button>}
      {(a.status === 'booked' || a.status === 'checked_in') && (desk || own) &&
        <ConfirmCancel busy={change.isPending} onConfirm={() => change.mutate('cancelled')} />}
      {moving && <MoveDialog appointment={a} onClose={() => setMoving(false)} />}
    </div>
  );
}
const ConfirmCancel = (p: { busy: boolean; onConfirm: () => void }) => <ConfirmButton question="Cancel this appointment?" confirm="Yes, cancel it" {...p}>Cancel</ConfirmButton>;
