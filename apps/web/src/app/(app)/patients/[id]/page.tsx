'use client';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AppointmentActions, BookDialog } from '@/components/booking';
import { Consents } from '@/components/consents';
import { Sharing } from '@/components/exchange';
import { Helper } from '@/components/helper';
import { Invoices } from '@/components/invoices';
import { EditPatient } from '@/components/patient-list';
import { ClinicalRecord } from '@/components/records';
import { Button, Empty, Load, PageHead, Problem, Status } from '@/components/ui';
import type { ApiError } from '@/lib/api';
import { useApi } from '@/lib/data';
import { age, dayAndTime, plainDate, todayIn } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Appointment, One, Page, Patient } from '@/lib/types';

export default function PatientPage() {
  const { id } = useParams<{ id: string }>();
  const { role, timeZone } = useMe();
  const [open, setOpen] = useState<'book' | 'edit' | null>(null);
  const patient = useApi<One<Patient>>(`/patients/${id}`);
  const desk = role === 'receptionist';
  return (
    <Load from={patient}>{({ data: p }) => (
      <>
        <PageHead title={p.fullName} sub={`${p.mrn}, ${age(p.dateOfBirth, todayIn(timeZone))} years, born ${plainDate(p.dateOfBirth)}, ${p.sex === 'unknown' ? 'sex not known' : p.sex}${p.phone ? `, ${p.phone}` : ''}`}>
          {desk && <><Button onClick={() => setOpen('edit')}>Edit details</Button><Button kind="main" onClick={() => setOpen('book')}>Book appointment</Button></>}
        </PageHead>
        {desk && <><Coming patientId={id} /><section className="mt-9"><h2 className="mb-1">Appointment helper</h2><p className="mb-3 text-quiet">Say what the patient needs. The helper prepares it, and you decide.</p><Helper patientId={id} /></section><section className="mt-9"><h2 className="mb-1">Consent</h2><p className="mb-3 text-quiet">Change this only when the patient asks you to.</p><Consents patientId={id} /></section></>}
        {(role === 'doctor' || role === 'nurse') && <ClinicalRecord patientId={id} after={<Sharing patientId={id} />} />}
        {role === 'billing_officer' && <Invoices patientId={id} />}
        {open === 'book' && <BookDialog patientId={id} patientName={p.fullName} onClose={() => setOpen(null)} />}
        {open === 'edit' && <EditPatient patient={p} onClose={() => setOpen(null)} />}
      </>
    )}</Load>
  );
}

function Coming({ patientId }: { patientId: string }) {
  const { timeZone } = useMe();
  const [error, setError] = useState<ApiError | null>(null);
  const [from] = useState(() => new Date(Date.now() - 12 * 3_600_000).toISOString());
  const list = useApi<Page<Appointment>>(`/appointments?patientId=${patientId}&from=${from}&pageSize=50`);
  return (
    <section><h2 className="mb-3">Coming appointments</h2><Problem error={error} />
      <Load from={list}>{(l) => { const items = l.data.filter((a) => a.status !== 'cancelled'); return items.length === 0 ? <Empty>No coming appointments.</Empty> : (
        <ul className="border-t border-rule">{items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-rule py-3">
            <div><p className="font-semibold">{dayAndTime(a.startsAt, timeZone)}</p><p>{a.providerName} <Status value={a.status} /></p></div>
            <AppointmentActions appointment={a} onError={setError} />
          </li>))}</ul>); }}</Load>
    </section>
  );
}
