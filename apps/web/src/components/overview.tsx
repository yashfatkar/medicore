'use client';
import { useState } from 'react';
import { useStream } from '@/lib/stream';
import { Feedback } from './feedback';
import { Button, Problem } from './ui';

type Event = { type: 'facts'; facts: string[] } | { type: 'overview'; runId: string; outcome: string; sentences: { text: string; facts: number[] }[]; leftOut: number };

/** Short overview of a record. Each sentence shows the facts behind it, so it can be checked. */
export function Overview({ patientId }: { patientId: string }) {
  const [facts, setFacts] = useState<string[] | null>(null);
  const [end, setEnd] = useState<Extract<Event, { type: 'overview' }> | null>(null);
  const s = useStream<Event>((e) => { if (e.type === 'facts') setFacts(e.facts); else setEnd(e); });
  const go = () => { setFacts(null); setEnd(null); void s.start(`/patients/${patientId}/overview`, {}); };
  return (
    <section className="border-y border-rule py-4" aria-busy={s.busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2>Overview by the assistant</h2><p className="text-quiet">A draft from recent visits, active prescriptions and latest lab results. Always check the record.</p></div>
        {s.busy ? <Button onClick={s.stop}>Stop</Button> : <Button onClick={go}>{end ? 'Prepare again' : 'Prepare overview'}</Button>}
      </div>
      {s.error && <div className="mt-3"><Problem error={s.error} /></div>}
      {s.busy && <p role="status" className="mt-3 text-quiet">{facts ? 'The facts are ready. Writing the overview, this can take a minute…' : 'Reading the record…'}</p>}
      {end?.outcome === 'answered' && <div className="mt-4">
        <ul className="max-w-prose list-disc space-y-1 pl-5">{end.sentences.map((x, n) => <li key={n}>{x.text} <span className="text-sm text-quiet">(fact {x.facts.join(', ')})</span></li>)}</ul>
        {end.leftOut > 0 && <p className="mt-2 text-sm text-quiet">{end.leftOut} {end.leftOut === 1 ? 'sentence was' : 'sentences were'} removed, because the record does not support {end.leftOut === 1 ? 'it' : 'them'}.</p>}
      </div>}
      {end?.outcome === 'not_found' && <p className="mt-3">There is nothing in the record to summarise yet.</p>}
      {end?.outcome === 'sources_only' && <p className="mt-3 font-semibold">No safe overview could be written. These are the facts:</p>}
      {facts && facts.length > 0 && <details className="mt-3" open={end?.outcome === 'sources_only' || (!end && !s.busy)}><summary className="font-semibold">Facts used ({facts.length})</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-6">{facts.map((f, n) => <li key={n}>{f}</li>)}</ol></details>}
      {end && end.outcome === 'answered' && <Feedback runId={end.runId} />}
    </section>
  );
}
