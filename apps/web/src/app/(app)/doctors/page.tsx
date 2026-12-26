'use client';
import { useState } from 'react';
import { useProviders } from '@/components/booking';
import { Button, ConfirmButton, Empty, Input, Load, PageHead, Problem, Select, useNotice } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { dayAndTime, toInstant } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { One, Page } from '@/lib/types';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
interface Hours { weekday: number; starts: string; ends: string; slotMinutes: number }

export default function DoctorsPage() {
  const providers = useProviders();
  const [id, setId] = useState('');
  return <>
    <PageHead title="Hours and leave" />
    <Load from={providers}>{({ data }) => <div className="max-w-sm"><Select label="Doctor" value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose a doctor</option>{data.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}</Select></div>}</Load>
    {id && <div key={id}><WorkingHours id={id} /><Leave id={id} /></div>}
  </>;
}

function WorkingHours({ id }: { id: string }) {
  const hours = useApi<One<Hours[]>>(`/providers/${id}/schedule`);
  return <section className="mt-9"><h2 className="mb-1">Working hours</h2><p className="mb-4 text-quiet">Appointments that are already booked do not move when you change the hours.</p>
    <Load from={hours}>{({ data }) => <HoursForm key={JSON.stringify(data)} id={id} saved={data} />}</Load></section>;
}
function HoursForm({ id, saved }: { id: string; saved: Hours[] }) {
  const notice = useNotice();
  const [rows, setRows] = useState(saved);
  const set = (n: number, part: Partial<Hours>) => setRows(rows.map((r, i) => (i === n ? { ...r, ...part } : r)));
  const save = useAction(() => api(`/providers/${id}/schedule`, { method: 'PUT', body: { hours: rows } }), () => notice('Working hours saved'));
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {rows.length === 0 && <Empty>No working hours. Patients cannot book this doctor.</Empty>}
      {rows.map((r, n) => (
        <fieldset key={n} className="grid grid-cols-2 items-end gap-3 border-b border-rule pb-4 sm:grid-cols-[1fr_8rem_8rem_8rem_auto]">
          <legend className="sr-only">Hours {n + 1}</legend>
          <Select label="Day" value={r.weekday} onChange={(e) => set(n, { weekday: Number(e.target.value) })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</Select>
          <Input label="From" type="time" required value={r.starts} onChange={(e) => set(n, { starts: e.target.value })} />
          <Input label="To" type="time" required value={r.ends} onChange={(e) => set(n, { ends: e.target.value })} />
          <Select label="Slot length" value={r.slotMinutes} onChange={(e) => set(n, { slotMinutes: Number(e.target.value) })}>{[...new Set([10, 15, 20, 30, 45, 60, r.slotMinutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} minutes</option>)}</Select>
          <Button onClick={() => setRows(rows.filter((_, i) => i !== n))} aria-label={`Remove ${DAYS[r.weekday]} ${r.starts}`}>Remove</Button>
        </fieldset>
      ))}
      <Problem error={save.error} />
      <div className="flex flex-wrap gap-3"><Button disabled={rows.length >= 28} onClick={() => setRows([...rows, { weekday: 1, starts: '09:00', ends: '17:00', slotMinutes: 30 }])}>Add hours</Button>
        <Button type="submit" kind="main" busy={save.isPending}>Save working hours</Button></div>
    </form>
  );
}

function Leave({ id }: { id: string }) {
  const { timeZone } = useMe();
  const notice = useNotice();
  const list = useApi<Page<{ id: string; startsAt: string; endsAt: string; reason: string | null }>>(`/providers/${id}/time-off?pageSize=100`);
  const [v, setV] = useState({ fromDate: '', fromTime: '00:00', toDate: '', toTime: '23:59', reason: '' });
  const add = useAction(() => api(`/providers/${id}/time-off`, { method: 'POST', body: { startsAt: toInstant(v.fromDate, v.fromTime, timeZone), endsAt: toInstant(v.toDate, v.toTime, timeZone), ...(v.reason.trim() && { reason: v.reason.trim() }) } }),
    () => { notice('Leave added'); setV({ ...v, fromDate: '', toDate: '', reason: '' }); });
  const remove = useAction((x: string) => api(`/time-off/${x}`, { method: 'DELETE' }), () => notice('Leave removed'));
  const inWay = add.error?.code === 'HAS_APPOINTMENTS' ? (add.error.details as { id: string; startsAt: string }[]) : [];
  const set = (k: keyof typeof v) => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value }) });
  return (
    <section className="mt-10"><h2 className="mb-3">Leave</h2>
      <Problem error={remove.error} />
      <Load from={list}>{(l) => l.data.length === 0 ? <Empty>No coming leave.</Empty> : <ul className="border-t border-rule">{l.data.map((o) => (
        <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-rule py-3"><p>{dayAndTime(o.startsAt, timeZone)} until {dayAndTime(o.endsAt, timeZone)}{o.reason && <span className="text-quiet">, {o.reason}</span>}</p>
          <ConfirmButton question="Remove this leave?" confirm="Yes, remove" busy={remove.isPending} onConfirm={() => remove.mutate(o.id)}>Remove</ConfirmButton></li>))}</ul>}</Load>
      <form className="mt-5 space-y-4 bg-floor p-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <h3>Add leave</h3>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4"><Input label="From date" type="date" required {...set('fromDate')} /><Input label="From time" type="time" required {...set('fromTime')} /><Input label="To date" type="date" required min={v.fromDate} {...set('toDate')} /><Input label="To time" type="time" required {...set('toTime')} /></div>
        <Input label="Reason (optional)" hint="Only administrators can read it." maxLength={200} {...set('reason')} />
        <Problem error={add.error} />
        {inWay.length > 0 && <ul className="list-disc pl-6">{inWay.map((a) => <li key={a.id}>{dayAndTime(a.startsAt, timeZone)}</li>)}</ul>}
        <Button type="submit" kind="main" busy={add.isPending}>Add leave</Button>
      </form>
    </section>
  );
}
