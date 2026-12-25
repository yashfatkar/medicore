'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useAction } from '@/lib/data';
import { Button, Problem, TextArea } from './ui';

export function Feedback({ runId }: { runId: string }) {
  const [state, setState] = useState<'open' | 'wrong' | 'done'>('open');
  const [comment, setComment] = useState('');
  const send = useAction((helpful: boolean) => api(`/assistant/runs/${runId}/feedback`, { method: 'PUT', body: { helpful, ...(!helpful && comment.trim() && { comment: comment.trim() }) } }), () => setState('done'));
  if (state === 'done') return <p role="status" className="mt-3 text-quiet">Thank you. Your feedback was saved.</p>;
  return (
    <div className="mt-3 space-y-3">
      <Problem error={send.error} />
      {state === 'open' ? <div className="flex flex-wrap items-center gap-2"><span>Was this right?</span><Button busy={send.isPending} onClick={() => send.mutate(true)}>Yes</Button><Button onClick={() => setState('wrong')}>No</Button></div>
        : <form className="max-w-lg space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate(false); }}>
          <TextArea label="What would be correct? (optional)" hint="Do not write names or health details. An administrator reads this." rows={3} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} />
          <Button type="submit" kind="main" busy={send.isPending}>Send feedback</Button></form>}
    </div>
  );
}
