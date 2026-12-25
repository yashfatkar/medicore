'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type ApiError } from '@/lib/api';
import { useAction } from '@/lib/data';
import { clock, dayAndTime, plainDate } from '@/lib/format';
import { useMe } from '@/lib/session';
import { useStream } from '@/lib/stream';
import type { One } from '@/lib/types';
import { Button, ConfirmButton, Load, Problem, TextArea, useNotice } from './ui';

interface Proposal { tool: string; canUndo: boolean; doctorName: string; startsAt?: string; oldStartsAt?: string; fromDate?: string; toDate?: string }
export interface Run {
  id: string; source: 'web' | 'mcp'; status: string; reason: string | null; revision: number; proposal: Proposal | null; messages: string[]; expiresAt: string; undoUntil: string | null;
  steps: { kind: string; name: string; outcome: string }[]; choices: { ref: string; doctor: string; department: string | null; startsAt: string | null }[];
}
type Event = { type: 'started'; id: string } | { type: 'step'; tool: string; ok: boolean } | { type: 'run'; run: Run };

const STEP: Record<string, string> = {
  list_appointments: 'Looked at the coming appointments', list_doctors: 'Looked at the list of doctors', find_free_times: 'Looked for free times',
  book_appointment: 'Prepared a booking', move_appointment: 'Prepared a new time', cancel_appointment: 'Prepared a cancellation', join_waiting_list: 'Prepared a place on the waiting list',
};
const ASKS: Record<string, string> = {
  need_task: 'Do you want to book, move or cancel an appointment, or join a waiting list?', need_doctor: 'Which doctor?', need_date: 'For which day?', which_appointment: 'Which appointment do you mean?',
  no_appointment: 'There is no coming appointment. Do you want to book one?', no_free_time: 'I found no free time that fits. Try other days, or join the waiting list.',
  SLOT_TAKEN: 'Somebody else has just taken this time. Nothing was changed. Shall I look for another one?', PATIENT_BUSY: 'There is already an appointment at this time. Nothing was changed. Shall I look for another time?',
  APPOINTMENT_CHANGED: 'The appointment was changed in the meantime, so I changed nothing. What do you want to do now?',
};
const REFUSED: Record<string, string> = {
  emergency: 'This may be an emergency. Call 112 in India, or your local emergency number, or go to the emergency department now.',
  crisis: 'You do not have to go through this alone. If you are in danger, call 112 now. In India you can also call Tele-MANAS at 14416 at any time.',
  medical: 'I cannot give medical advice. Please ask your doctor or nurse.', records: 'I can only help with appointments, not with records.', instructions: 'I cannot do that. I can book, move or cancel an appointment.',
};
const EXAMPLES = ['Book Dr Asha next week in the morning', 'Move my appointment to Friday', 'Cancel my appointment'];

/** The helper prepares a change. Only the button of a person carries it out. */
export function Helper({ patientId }: { patientId?: string }) {
  const path = `/agent/runs/latest${patientId ? `?patientId=${patientId}` : ''}`;
  // Not kept in memory after leaving the page: an old proposal must never be shown again.
  const latest = useQuery<One<Run | null>, ApiError>({ queryKey: [path], queryFn: () => api(path), gcTime: 0, refetchOnWindowFocus: false });
  return <Load from={latest}>{(l) => <Panel saved={l.data} patientId={patientId} />}</Load>;
}
const open = (r: Run | null) => !!r && ['working', 'needs_input', 'waiting_approval'].includes(r.status);

function Panel({ saved, patientId }: { saved: Run | null; patientId?: string }) {
  const notice = useNotice();
  // A request that is still open, or can still be undone, is shown again after the page was closed.
  const [run, setRun] = useState<Run | null>(open(saved) || saved?.undoUntil ? saved : null);
  const [text, setText] = useState('');
  const [did, setDid] = useState<string[]>([]);
  const s = useStream<Event>((e) => { if (e.type === 'step' && e.ok) setDid((d) => [...d, e.tool]); if (e.type === 'run') setRun(e.run); });
  const act = useAction((a: 'approve' | 'undo' | 'cancel') => api<One<Run> | undefined>(`/agent/runs/${run!.id}/${a}`, { method: 'POST', body: a === 'approve' ? { revision: run!.revision } : {} }), (r, a) => {
    if (r) setRun(r.data); else setRun(null);
    if (a === 'approve' && r?.data.status === 'done') notice('Done');
    if (a === 'undo') notice('Undone');
    if (a === 'cancel') notice('Stopped. Nothing was changed.');
  });
  const say = async (value: string) => {
    const t = value.trim();
    if (t.length < 2 || s.busy) return;
    setDid([]); setText(''); act.reset();
    const going = run && open(run) && run.source === 'web';
    if (!going) setRun(null);
    await s.start(going ? `/agent/runs/${run.id}/continue` : '/agent/runs', going ? { text: t } : { request: t, ...(patientId && { patientId }) });
  };
  const resume = async () => { act.reset(); await s.start(`/agent/runs/${run!.id}/continue`, {}); };
  const busy = s.busy || act.isPending;
  const talking = !run || open(run);
  return (
    <div className="max-w-2xl space-y-5" aria-busy={busy}>
      {run && run.messages.length > 0 && <ol className="space-y-1">{run.messages.map((m, n) => <li key={n} className="border-l-8 border-line pl-4 font-semibold break-words">{/^[DA]\d+$/.test(m) ? 'My choice' : m}</li>)}</ol>}
      {s.busy && <div role="status"><p className="text-quiet">Working. Nothing is changed without you…</p><Steps list={did} /></div>}
      {!s.busy && run && <div aria-live="polite"><Answer run={run} busy={busy} onAct={(a) => act.mutate(a)} onSay={(t) => void say(t)} onResume={() => void resume()} /></div>}
      <Problem error={act.error} />
      {s.error && <><Problem error={s.error} /><p>You can still use the normal booking pages.</p></>}
      {talking && !(run?.source === 'mcp') && <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void say(text); }}>
        <TextArea label={!run ? 'What do you need?' : run.status === 'waiting_approval' ? 'Or say what should be different' : 'Your answer'} hint="Write in English. Do not write health details." rows={2} maxLength={300} value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void say(text); } }} />
        <div className="flex flex-wrap gap-2">{s.busy ? <Button onClick={s.stop}>Stop</Button> : <Button type="submit" kind={run?.status === 'waiting_approval' ? 'plain' : 'main'} disabled={text.trim().length < 2 || busy}>Send</Button>}</div>
      </form>}
      {!run && !s.busy && <div><p className="mb-2">For example:</p><div className="flex flex-wrap gap-2">{EXAMPLES.map((e) => <Button key={e} onClick={() => void say(e)}>{e}</Button>)}</div></div>}
      {run && !open(run) && !s.busy && <Button onClick={() => { setRun(null); setDid([]); act.reset(); }}>New request</Button>}
    </div>
  );
}
const Steps = ({ list }: { list: string[] }) => <ul className="mt-2 list-disc pl-5 text-quiet">{list.map((t, n) => <li key={n}>{STEP[t] ?? t}</li>)}</ul>;

function Answer({ run, busy, onAct, onSay, onResume }: { run: Run; busy: boolean; onAct: (a: 'approve' | 'undo' | 'cancel') => void; onSay: (t: string) => void; onResume: () => void }) {
  const { timeZone } = useMe();
  const stop = <ConfirmButton question="Stop this request?" confirm="Yes, stop" busy={busy} onConfirm={() => onAct('cancel')}>Stop request</ConfirmButton>;
  const steps = run.steps.filter((x) => x.kind === 'tool' && x.outcome === 'ok').map((x) => x.name);
  const p = run.proposal;
  switch (run.status) {
    case 'waiting_approval': return <section aria-label="Proposal" className="bg-note px-5 py-4">
      {run.source === 'mcp' && <p className="mb-1 font-semibold">Another program that uses your login prepared this. Approve it only if you asked for it.</p>}
      <h3 className="text-xl font-semibold">{TITLE[p!.tool]}</h3><Details p={p!} tz={timeZone} />
      <p className="mt-2">{p!.canUndo ? 'You can undo it for 15 minutes.' : <strong>This cannot be undone.</strong>} The proposal is valid until {clock(run.expiresAt, timeZone)}.</p>
      <div className="mt-3 flex flex-wrap gap-2"><Button kind="main" busy={busy} onClick={() => onAct('approve')}>{BUTTON[p!.tool]}</Button>
        {run.source === 'web' && p!.startsAt && p!.tool !== 'cancel_appointment' && <Button busy={busy} onClick={() => onSay('Another time please')}>Another time</Button>}{stop}</div>
      <details className="mt-3"><summary className="font-semibold">What the helper did</summary><Steps list={steps} /></details></section>;
    case 'needs_input': return <section aria-label="Question"><p className="text-lg font-semibold">{ASKS[run.reason ?? ''] ?? 'That did not work, and nothing was changed. What do you want to do now?'}</p>
      <div className="mt-3 flex flex-wrap gap-2">{run.choices.map((c) => <Button key={c.ref} busy={busy} onClick={() => onSay(c.ref)}>{c.doctor}{c.department && `, ${c.department}`}{c.startsAt && `, ${dayAndTime(c.startsAt, timeZone)}`}</Button>)}
        {['SLOT_TAKEN', 'PATIENT_BUSY'].includes(run.reason ?? '') && <Button kind="main" busy={busy} onClick={() => onSay('Another time please')}>Look for another time</Button>}
        {run.reason === 'no_free_time' && <Button busy={busy} onClick={() => onSay('Put me on the waiting list')}>Join the waiting list</Button>}{stop}</div></section>;
    case 'working': return <section aria-label="Paused"><p className="font-semibold">{run.reason === 'model_unavailable' ? 'The helper is not available right now.' : 'The helper has stopped in the middle.'} Nothing was changed, and your request is saved.</p>
      <div className="mt-3 flex flex-wrap gap-2"><Button kind="main" busy={busy} onClick={onResume}>Go on</Button>{stop}</div></section>;
    case 'done': return <section aria-label="Result"><p className="text-lg font-semibold text-good">{DONE[p!.tool]}</p><Details p={p!} tz={timeZone} />
      {run.undoUntil && <div className="mt-3"><ConfirmButton question="Undo this change?" confirm="Yes, undo" busy={busy} onConfirm={() => onAct('undo')}>Undo (until {clock(run.undoUntil, timeZone)})</ConfirmButton></div>}</section>;
    case 'undone': return <p className="font-semibold">The change was undone.</p>;
    case 'refused': { const urgent = run.reason === 'emergency' || run.reason === 'crisis'; return <p role={urgent ? 'alert' : undefined} className={`font-semibold ${urgent ? 'border-l-4 border-stop bg-stop-soft px-4 py-3' : ''}`}>{REFUSED[run.reason ?? ''] ?? REFUSED.instructions}</p>; }
    case 'escalated': return <p className="font-semibold">I cannot do this. Nothing was changed. Please use the normal booking pages, or ask at reception.</p>;
    default: return <p className="font-semibold">This request has ended. Nothing was changed.</p>;
  }
}
const TITLE: Record<string, string> = { book_appointment: 'Book this appointment?', move_appointment: 'Move the appointment?', cancel_appointment: 'Cancel this appointment?', join_waiting_list: 'Join the waiting list?' };
const BUTTON: Record<string, string> = { book_appointment: 'Yes, book it', move_appointment: 'Yes, move it', cancel_appointment: 'Yes, cancel it', join_waiting_list: 'Yes, join the list' };
const DONE: Record<string, string> = { book_appointment: 'Appointment booked', move_appointment: 'Appointment moved', cancel_appointment: 'Appointment cancelled', join_waiting_list: 'Added to the waiting list' };
const Details = ({ p, tz }: { p: Proposal; tz: string }) => <div className="mt-1 text-lg"><p>{p.doctorName}</p>
  {p.oldStartsAt && <p>From <s>{dayAndTime(p.oldStartsAt, tz)}</s></p>}{p.startsAt && <p>{p.oldStartsAt && 'To '}<strong>{dayAndTime(p.startsAt, tz)}</strong></p>}{p.fromDate && <p><strong>{plainDate(p.fromDate)} to {plainDate(p.toDate!)}</strong></p>}</div>;
