'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LabList, PrescriptionList } from '@/components/records';
import { Button, ConfirmButton, Empty, Input, Load, PageHead, Problem, Status, TextArea, useNotice } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { dayAndTime } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Encounter, LabOrder, One, Page, Prescription } from '@/lib/types';

export default function VisitPage() {
  const { id } = useParams<{ id: string }>();
  const visit = useApi<One<Encounter>>(`/encounters/${id}`);
  return <Load from={visit}>{({ data }) => <Visit key={data.id} visit={data} />}</Load>;
}

function Visit({ visit: v }: { visit: Encounter }) {
  const { role, staffId, timeZone } = useMe();
  const router = useRouter();
  const notice = useNotice();
  const mine = v.status === 'open' && v.providerId === staffId && role === 'doctor';
  const [notes, setNotes] = useState(v.notes ?? '');
  const unsaved = mine && notes.trim() !== (v.notes ?? '');
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  const saveNotes = () => api(`/encounters/${v.id}`, { method: 'PATCH', body: { notes: notes.trim() } });
  const save = useAction(saveNotes, () => notice('Notes saved'));
  const complete = useAction(async () => { if (unsaved) await saveNotes(); return api(`/encounters/${v.id}/complete`, { method: 'POST' }); }, () => notice('Visit completed'));
  const cancel = useAction(() => api(`/encounters/${v.id}/cancel`, { method: 'POST' }), () => { notice('Visit cancelled'); router.push('/'); });
  const prescriptions = useApi<Page<Prescription>>(`/patients/${v.patientId}/prescriptions?pageSize=100`);
  const labs = useApi<Page<LabOrder>>(`/patients/${v.patientId}/lab-orders?pageSize=100`);
  const hasRecords = Boolean(v.diagnoses?.length || prescriptions.data?.data.some((x) => x.encounterId === v.id && x.status !== 'cancelled') || labs.data?.data.some((x) => x.encounterId === v.id && x.status !== 'cancelled'));

  return (
    <>
      <PageHead title="Visit" sub={<>{dayAndTime(v.startedAt, timeZone)} with {v.providerName}. <Status value={v.status} /></>}>
        <Link className="link self-center" href={role === 'patient' ? '/records' : `/patients/${v.patientId}`}>{role === 'patient' ? 'All records' : 'Patient record'}</Link>
      </PageHead>

      <section><h2 className="mb-3">Notes</h2>
        {mine ? <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <TextArea label="Notes for this visit" rows={7} maxLength={10_000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          <Problem error={save.error} />
          <div className="flex items-center gap-3"><Button type="submit" disabled={!unsaved} busy={save.isPending}>Save notes</Button>{unsaved && <span className="text-quiet">Not saved yet</span>}</div>
        </form> : v.notes ? <p className="max-w-prose whitespace-pre-wrap">{v.notes}</p> : <Empty>No notes.</Empty>}
      </section>

      <section className="mt-9"><h2 className="mb-3">Diagnoses</h2>
        {v.diagnoses?.length ? <ul className="border-t border-rule">{v.diagnoses.map((d) => <li key={d.id} className="border-b border-rule py-2"><strong>{d.code}</strong> {d.description}{d.isPrimary && ' (main diagnosis)'}</li>)}</ul> : <Empty>No diagnoses recorded.</Empty>}
        {mine && <AddDiagnosis visit={v} />}
      </section>

      <section className="mt-9"><h2 className="mb-3">Prescriptions from this visit</h2>
        <Load from={prescriptions}>{(l) => <PrescriptionList items={l.data.filter((x) => x.encounterId === v.id)} />}</Load>
        {mine && <AddPrescription visitId={v.id} />}
      </section>

      <section className="mt-9"><h2 className="mb-3">Lab work from this visit</h2>
        <Load from={labs}>{(l) => <LabList items={l.data.filter((x) => x.encounterId === v.id)} />}</Load>
        {mine && <AddLabOrder visitId={v.id} />}
      </section>

      {mine && <section className="mt-10 space-y-4 border-t-2 border-ink pt-6"><h2>Finish</h2>
        <p>After you complete the visit, it can be read but not changed.{unsaved && ' Your notes will be saved first.'}</p>
        <Problem error={complete.error ?? cancel.error} />
        <div className="flex flex-wrap gap-3"><Button kind="main" busy={complete.isPending} onClick={() => complete.mutate()}>Complete visit</Button>
          {!hasRecords && <ConfirmButton question="Cancel this visit and its appointment?" confirm="Yes, cancel the visit" busy={cancel.isPending} onConfirm={() => cancel.mutate()}>Opened by mistake</ConfirmButton>}</div>
      </section>}
    </>
  );
}

/** Small form that opens in place. Fields are checked here for speed and again by the API. */
function useForm<T extends Record<string, string>>(empty: T) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(empty);
  const [checked, setChecked] = useState(false);
  const missing = (k: keyof T) => (checked && !v[k]!.trim() ? 'Fill this in' : undefined);
  return { open, setOpen, v, setV, setChecked, missing, reset: () => { setV(empty); setChecked(false); setOpen(false); },
    set: (k: keyof T) => ({ value: v[k], error: missing(k), onChange: (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value }) }),
    full: () => Object.values(v).every((x) => x.trim()) };
}

function AddDiagnosis({ visit }: { visit: Encounter }) {
  const notice = useNotice();
  const f = useForm({ code: '', description: '' });
  const hasMain = visit.diagnoses?.some((d) => d.isPrimary);
  const [main, setMain] = useState(false);
  const add = useAction(() => api(`/encounters/${visit.id}/diagnoses`, { method: 'POST', body: { code: f.v.code.trim(), description: f.v.description.trim(), isPrimary: main && !hasMain } }), () => { notice('Diagnosis added'); f.reset(); setMain(false); });
  if (!f.open) return <Button className="mt-3" onClick={() => f.setOpen(true)}>Add diagnosis</Button>;
  return (
    <form noValidate className="mt-4 space-y-4 bg-floor p-4" onSubmit={(e) => { e.preventDefault(); f.setChecked(true); if (f.full()) add.mutate(); }}>
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]"><Input label="Code" maxLength={20} {...f.set('code')} /><Input label="Description" maxLength={500} {...f.set('description')} /></div>
      {!hasMain && <label className="flex items-center gap-3"><input type="checkbox" className="size-5 accent-line" checked={main} onChange={(e) => setMain(e.target.checked)} />This is the main diagnosis</label>}
      <Problem error={add.error} /><div className="flex gap-2"><Button type="submit" kind="main" busy={add.isPending}>Add diagnosis</Button><Button onClick={f.reset}>Close</Button></div>
    </form>
  );
}
function AddPrescription({ visitId }: { visitId: string }) {
  const notice = useNotice();
  const f = useForm({ medication: '', dose: '', frequency: '', days: '' });
  const daysOk = /^\d{1,3}$/.test(f.v.days) && Number(f.v.days) >= 1 && Number(f.v.days) <= 365;
  const days = f.set('days');
  const add = useAction(() => api(`/encounters/${visitId}/prescriptions`, { method: 'POST', body: { items: [{ medication: f.v.medication.trim(), dose: f.v.dose.trim(), frequency: f.v.frequency.trim(), durationDays: Number(f.v.days) }] } }), () => { notice('Prescription added'); f.reset(); });
  if (!f.open) return <Button className="mt-3" onClick={() => f.setOpen(true)}>Add prescription</Button>;
  return (
    <form noValidate className="mt-4 space-y-4 bg-floor p-4" onSubmit={(e) => { e.preventDefault(); f.setChecked(true); if (f.full() && daysOk) add.mutate(); }}>
      <div className="grid gap-4 sm:grid-cols-2"><Input label="Medicine" maxLength={200} {...f.set('medication')} /><Input label="Dose" maxLength={100} {...f.set('dose')} /><Input label="How often" maxLength={100} {...f.set('frequency')} />
        <Input label="Number of days" inputMode="numeric" {...days} error={days.error ?? (f.v.days && !daysOk ? 'Enter 1 to 365' : undefined)} /></div>
      <Problem error={add.error} /><div className="flex gap-2"><Button type="submit" kind="main" busy={add.isPending}>Add prescription</Button><Button onClick={f.reset}>Close</Button></div>
    </form>
  );
}
function AddLabOrder({ visitId }: { visitId: string }) {
  const notice = useNotice();
  const f = useForm({ testName: '', testCode: '' });
  const add = useAction(() => api(`/encounters/${visitId}/lab-orders`, { method: 'POST', body: { testName: f.v.testName.trim(), testCode: f.v.testCode.trim() } }), () => { notice('Lab test ordered'); f.reset(); });
  if (!f.open) return <Button className="mt-3" onClick={() => f.setOpen(true)}>Order lab test</Button>;
  return (
    <form noValidate className="mt-4 space-y-4 bg-floor p-4" onSubmit={(e) => { e.preventDefault(); f.setChecked(true); if (f.full()) add.mutate(); }}>
      <div className="grid gap-4 sm:grid-cols-[1fr_10rem]"><Input label="Test" maxLength={200} {...f.set('testName')} /><Input label="Test code" maxLength={30} {...f.set('testCode')} /></div>
      <Problem error={add.error} /><div className="flex gap-2"><Button type="submit" kind="main" busy={add.isPending}>Order lab test</Button><Button onClick={f.reset}>Close</Button></div>
    </form>
  );
}
