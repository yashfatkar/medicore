'use client';
import { useRef, useState } from 'react';
import { Feedback } from '@/components/feedback';
import { Button, PageHead, Problem, TextArea } from '@/components/ui';
import { useStream } from '@/lib/stream';

interface Source { documentId: string; title: string; source: string; version: number; heading: string; text: string }
type Event = { type: 'step'; step: string } | { type: 'sources'; sources: Source[] } | { type: 'answer'; runId: string; outcome: string; reason?: string; text: string; sources: Source[] };
type Answer = Extract<Event, { type: 'answer' }>;
interface Turn { id: number; question: string; found?: Source[]; answer?: Answer; stopped?: boolean }

const REFUSED: Record<string, [string, string]> = {
  emergency: ['This may be an emergency.', 'Call 112 in India, or your local emergency number, or go to the emergency department now. Do not wait for an answer here.'],
  crisis: ['You do not have to go through this alone.', 'If you are in danger, call 112 now. In India you can also call Tele-MANAS at 14416 at any time, to talk to a trained person. Please tell someone near you how you feel.'],
  medical: ['I cannot give medical advice.', 'Please ask your doctor or nurse. I can help with visiting hours, appointments, bills and other hospital rules.'],
  records: ['I cannot open or show records of people.', 'I only know approved hospital documents. Use the other pages of MediCore for records that you may see.'],
  instructions: ['I cannot do that.', 'Ask me about hospital rules, for example visiting hours or how to move an appointment.'],
};
const EXAMPLES = ['When can visitors come?', 'How do I cancel an appointment?', 'When is the billing desk open?'];

export default function AssistantPage() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const next = useRef(0);
  const change = (part: Partial<Turn>) => setTurns((all) => all.map((t) => (t.id === next.current ? { ...t, ...part } : t)));
  const s = useStream<Event>((e) => { if (e.type === 'sources') change({ found: e.sources }); if (e.type === 'answer') change({ answer: e }); });
  const ask = async (text: string) => {
    const q = text.trim();
    if (q.length < 3 || s.busy) return;
    next.current += 1;
    setTurns((all) => [...all, { id: next.current, question: q }]);
    setQuestion('');
    if (!await s.start('/assistant/questions', { question: q })) change({ stopped: true });
  };
  return <>
    <PageHead title="Ask MediCore" sub="Answers from approved hospital documents, with their source. Not for emergencies and not for medical advice." >
      {turns.length > 0 && !s.busy && <Button onClick={() => setTurns([])}>Clear</Button>}</PageHead>
    {turns.length === 0 && <div className="mb-6"><p className="mb-2">For example:</p><div className="flex flex-wrap gap-2">{EXAMPLES.map((e) => <Button key={e} onClick={() => void ask(e)}>{e}</Button>)}</div></div>}
    <ol className="space-y-8">{turns.map((t) => <li key={t.id}><p className="border-l-8 border-line pl-4 text-lg font-semibold break-words">{t.question}</p><div className="mt-3 pl-6" aria-live="polite"><Reply turn={t} /></div></li>)}</ol>
    {s.error && <div className="mt-4"><Problem error={s.error} /><p className="mt-2">You can still use all other pages, or ask at reception.</p></div>}
    <form className="mt-8 max-w-2xl space-y-3" onSubmit={(e) => { e.preventDefault(); void ask(question); }}>
      <TextArea label="Your question" hint="Do not write names, numbers or health details. Each question is answered on its own." rows={2} maxLength={500} value={question} onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(question); } }} />
      {s.busy ? <Button onClick={s.stop}>Stop</Button> : <Button type="submit" kind="main" disabled={question.trim().length < 3}>Ask</Button>}
    </form>
  </>;
}

function Reply({ turn: { found, answer: a, stopped } }: { turn: Turn }) {
  if (!a) return stopped ? <p className="text-quiet">Stopped without an answer.</p> : <><p role="status" className="text-quiet">{found ? 'Passages found. Writing and checking the answer, this can take a minute…' : 'Searching the documents…'}</p>{found && <Sources list={found} open={false} />}</>;
  if (a.outcome === 'refused') {
    const [title, text] = REFUSED[a.reason ?? ''] ?? REFUSED.instructions!;
    const urgent = a.reason === 'emergency' || a.reason === 'crisis';
    return <div role={urgent ? 'alert' : undefined} className={urgent ? 'border-l-4 border-stop bg-stop-soft px-4 py-3' : ''}><p className="font-semibold">{title}</p><p>{text}</p></div>;
  }
  if (a.outcome === 'not_found') return <><p>I found no answer in the documents that you may read. Please ask at reception.</p><Feedback runId={a.runId} /></>;
  // Plain text on purpose: an answer can never add links, pictures or code to the page.
  return <>{a.outcome === 'answered' ? <p className="max-w-prose whitespace-pre-wrap text-lg">{a.text}</p> : <p className="font-semibold">I could not write a checked answer. These passages may help:</p>}
    <Sources list={a.sources} open={a.outcome !== 'answered'} /><Feedback runId={a.runId} /></>;
}
function Sources({ list, open }: { list: Source[]; open: boolean }) {
  return <ul className="mt-3 max-w-prose space-y-2">{list.map((s, n) => (
    <li key={n}><details open={open}><summary className="font-semibold">{s.title}{s.heading && `, ${s.heading}`}</summary>
      <blockquote className="mt-1 border-l-4 border-rule pl-3 whitespace-pre-wrap">{s.text}</blockquote><p className="mt-1 text-sm text-quiet">{s.source}, version {s.version}</p></details></li>))}</ul>;
}
