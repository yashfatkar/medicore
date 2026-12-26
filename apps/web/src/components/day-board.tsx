'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, type ApiError } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { addDays, clock, longDate, todayIn, toInstant } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Appointment, Encounter, One, Page } from '@/lib/types';
import { AppointmentActions, useProviders } from './booking';
import { Button, Empty, Input, Load, PageHead, Pager, Problem, Select, Status } from './ui';

/** The day as a time line, for reception, nurses and doctors. */
export function DayBoard() {
  const { role, timeZone } = useMe();
  const today = todayIn(timeZone);
  const [date, setDate] = useState(today);
  const [providerId, setProvider] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<ApiError | null>(null);
  const providers = useProviders();
  const query = new URLSearchParams({ from: toInstant(date, '00:00', timeZone), to: toInstant(addDays(date, 1), '00:00', timeZone), pageSize: '50', page: String(page), ...(providerId && { providerId }) });
  const list = useApi<Page<Appointment>>(`/appointments?${query}`);
  const show = (d: string) => { if (/^\d{4}-\d\d-\d\d$/.test(d)) { setDate(d); setPage(1); setError(null); } };
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);

  return (
    <>
      <PageHead title={date === today ? 'Today' : longDate(date)} sub={date === today ? longDate(date) : undefined}>
        <Button onClick={() => show(addDays(date, -1))}>Day before</Button>
        <Button disabled={date === today} onClick={() => show(today)}>Today</Button>
        <Button onClick={() => show(addDays(date, 1))}>Day after</Button>
      </PageHead>
      <div className="mb-6 grid max-w-xl gap-4 sm:grid-cols-2">
        <Input label="Go to date" type="date" value={date} onChange={(e) => show(e.target.value)} />
        {role !== 'doctor' && <Select label="Doctor" value={providerId} onChange={(e) => { setProvider(e.target.value); setPage(1); }}>
          <option value="">All doctors</option>
          {providers.data?.data.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
        </Select>}
      </div>
      {error && <div className="mb-4"><Problem error={error} /></div>}
      <Load from={list}>{(l) => l.data.length === 0
        ? <Empty>No appointments on this day.{role === 'receptionist' && <> To book one, <Link className="link" href="/patients">find the patient</Link>.</>}</Empty>
        : <>
          <ol className="border-l-8 border-line">
            {l.data.map((a) => {
              const current = Date.parse(a.startsAt) <= now && now < Date.parse(a.endsAt);
              const over = ['cancelled', 'no_show', 'completed'].includes(a.status);
              return (
                <li key={a.id} className={`grid gap-x-6 gap-y-2 border-b border-rule py-4 pl-5 sm:grid-cols-[6rem_1fr_auto] ${current ? 'bg-note' : ''}`}>
                  <div>
                    <time dateTime={a.startsAt} className={`text-2xl font-bold ${over ? 'text-quiet' : ''}`}>{clock(a.startsAt, timeZone)}</time>
                    <p className="text-sm text-quiet">to {clock(a.endsAt, timeZone)}{current && <strong className="text-ink">, now</strong>}</p>
                  </div>
                  <div className="min-w-0">
                    <p className="text-lg font-semibold">{a.status === 'held' ? a.patientName : <Link className="hover:underline" href={`/patients/${a.patientId}`}>{a.patientName}</Link>}</p>
                    {role !== 'doctor' && <p>{a.providerName}</p>}
                    {a.reason && <p className="break-words text-quiet">{a.reason}</p>}
                    <Status value={a.status} />
                  </div>
                  <div className="sm:text-right">
                    {role === 'doctor' ? <VisitButton appointment={a} onError={setError} /> : <AppointmentActions appointment={a} onError={setError} />}
                  </div>
                </li>
              );
            })}
          </ol>
          <Pager page={page} info={l.page} onChange={setPage} />
        </>}</Load>
    </>
  );
}

function VisitButton({ appointment: a, onError }: { appointment: Appointment; onError: (e: ApiError | null) => void }) {
  const router = useRouter();
  const start = useAction(async () => {
    onError(null);
    try {
      if (a.status === 'checked_in') return (await api<One<Encounter>>('/encounters', { method: 'POST', body: { appointmentId: a.id } })).data.id;
      const visits = await api<Page<Encounter>>(`/patients/${a.patientId}/encounters?pageSize=100`);
      return visits.data.find((v) => v.appointmentId === a.id)?.id;
    } catch (e) { onError(e as ApiError); throw e; }
  }, (id) => { if (id) router.push(`/visits/${id}`); });
  if (a.status === 'booked') return <p className="text-quiet">Not here yet</p>;
  if (!['checked_in', 'in_progress', 'completed'].includes(a.status)) return null;
  return <Button kind={a.status === 'completed' ? 'plain' : 'main'} busy={start.isPending} onClick={() => start.mutate()}>
    {{ checked_in: 'Start visit', in_progress: 'Continue visit' }[a.status as string] ?? 'Open visit'}</Button>;
}
