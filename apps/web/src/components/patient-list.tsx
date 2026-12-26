'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { plainDate, todayIn } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { One, Page, Patient } from '@/lib/types';
import { Button, Dialog, Empty, Input, Load, PageHead, Pager, Problem, Select, Wide, useNotice } from './ui';

export function PatientList() {
  const { role } = useMe();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  useEffect(() => { const t = setTimeout(() => { setSearch(text.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [text]);
  const list = useApi<Page<Patient>>(`/patients?${new URLSearchParams({ page: String(page), ...(search && { search }) })}`);
  const care = role === 'doctor' || role === 'nurse';
  return (
    <>
      <PageHead title="Patients" sub={care ? 'Patients in your care' : undefined}>
        {role === 'receptionist' && <Button kind="main" onClick={() => setAdding(true)}>Register patient</Button>}
      </PageHead>
      <div className="mb-6 max-w-md"><Input label="Find a patient" hint="Part of the name, or the full patient number" type="search" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} /></div>
      <Load from={list}>{(l) => l.data.length === 0
        ? <Empty>{search ? `No patient matches “${search}”.` : care ? 'Patients appear here when they have an appointment with you or your department.' : 'No patients yet.'}</Empty>
        : <>
          <Wide label="Patients table"><table className="table">
            <thead><tr><th scope="col">Name</th><th scope="col">Patient number</th><th scope="col">Born</th><th scope="col">Phone</th></tr></thead>
            <tbody>{l.data.map((p) => <tr key={p.id}><td><Link className="link" href={`/patients/${p.id}`}>{p.fullName}</Link></td><td>{p.mrn}</td><td>{plainDate(p.dateOfBirth)}</td><td>{p.phone ?? 'None'}</td></tr>)}</tbody>
          </table></Wide>
          <Pager page={page} info={l.page} onChange={setPage} />
        </>}</Load>
      {adding && <Register onClose={() => setAdding(false)} />}
    </>
  );
}

const phone = z.string().trim().regex(/^(\+?[0-9 -]{7,20})?$/, 'Enter a valid phone number, or leave it empty');
function Register({ onClose }: { onClose: () => void }) {
  const { timeZone } = useMe();
  const today = todayIn(timeZone);
  const router = useRouter();
  const notice = useNotice();
  const schema = z.object({
    fullName: z.string().trim().min(1, 'Enter the full name').max(200),
    dateOfBirth: z.string().refine((d) => d >= '1900-01-01' && d <= today, 'Enter a date of birth in the past'),
    sex: z.enum(['female', 'male', 'other', 'unknown'], 'Choose one'), phone, treatmentConsent: z.boolean(),
  });
  const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: { fullName: '', dateOfBirth: '', sex: '' as 'female', phone: '', treatmentConsent: false } });
  const save = useAction(({ phone: number, ...v }: z.infer<typeof schema>) => api<One<Patient>>('/patients', { method: 'POST', body: { ...v, ...(number && { phone: number }) } }),
    (r) => { notice(`Registered as ${r.data.mrn}`); router.push(`/patients/${r.data.id}`); });
  return (
    <Dialog title="Register patient" onClose={onClose}>
      <form noValidate className="space-y-5" onSubmit={handleSubmit((v) => save.mutate(v))}>
        <Input label="Full name" error={errors.fullName?.message} {...register('fullName')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <Input label="Date of birth" type="date" max={today} error={errors.dateOfBirth?.message} {...register('dateOfBirth')} />
          <Select label="Sex" error={errors.sex?.message} {...register('sex')}><option value="">Choose</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="unknown">Not known</option></Select>
        </div>
        <Input label="Phone (optional)" type="tel" error={errors.phone?.message} {...register('phone')} />
        <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 size-5 shrink-0 accent-line" {...register('treatmentConsent')} />
          <span>The patient agrees that doctors, nurses and the lab who care for them may open their records. Leave this empty if the patient has not agreed.</span></label>
        <Problem error={save.error} />
        <Button type="submit" kind="main" busy={save.isPending}>Register patient</Button>
      </form>
    </Dialog>
  );
}

export function EditPatient({ patient, onClose }: { patient: Patient; onClose: () => void }) {
  const notice = useNotice();
  const schema = z.object({ fullName: z.string().trim().min(1, 'Enter the full name').max(200), phone });
  const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: { fullName: patient.fullName, phone: patient.phone ?? '' } });
  const save = useAction((v: z.infer<typeof schema>) => api(`/patients/${patient.id}`, { method: 'PATCH', body: { fullName: v.fullName, phone: v.phone || null } }), () => { notice('Details saved'); onClose(); });
  return (
    <Dialog title="Edit details" onClose={onClose}>
      <form noValidate className="max-w-sm space-y-5" onSubmit={handleSubmit((v) => save.mutate(v))}>
        <Input label="Full name" error={errors.fullName?.message} {...register('fullName')} />
        <Input label="Phone (optional)" type="tel" error={errors.phone?.message} {...register('phone')} />
        <Problem error={save.error} />
        <Button type="submit" kind="main" busy={save.isPending}>Save details</Button>
      </form>
    </Dialog>
  );
}
