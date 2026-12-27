'use client';
import { useState } from 'react';
import { Button, Empty, Load, PageHead, Pager, Problem, Select, Status, Wide, useNotice } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { clock, day, dayAndTime } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Page } from '@/lib/types';

interface Message { id: string; kind: string; channel: 'email' | 'sms'; status: string; attempts: number; note: string | null; createdAt: string; nextAttemptAt: string }
const KINDS: Record<string, string> = { booked: 'Appointment booked', moved: 'Appointment moved', cancelled: 'Appointment cancelled', reminder: 'Reminder', waitlist_offer: 'Free time offered' };
const NOTES: Record<string, string> = {
  no_consent: 'The patient does not want messages', no_address: 'No email or phone number', out_of_date: 'The appointment changed before it was sent', not_delivered: 'The provider could not deliver it',
  not_reachable: 'The provider cannot be reached', too_slow: 'The provider was too slow', refused: 'The provider refused it', gave_up: 'Too many attempts',
};
const note = (n: string) => NOTES[n] ?? (n.startsWith('answer_') ? 'The provider has a problem' : 'MediCore had a problem');

export default function MessagesPage() {
  const { timeZone } = useMe();
  const notice = useNotice();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const list = useApi<Page<Message> & { waiting: { count: number; oldest: string | null } }>(`/messages?page=${page}${status && `&status=${status}`}`);
  const retry = useAction((id: string) => api(`/messages/${id}/retry`, { method: 'POST' }), () => notice('The message will be sent again'));
  return <>
    <PageHead title="Messages" sub="Emails and SMS about appointments. Names, addresses and texts are not shown here."><Button busy={list.isFetching} onClick={() => void list.refetch()}>Refresh</Button></PageHead>
    <div className="mb-6 max-w-xs"><Select label="Show" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
      <option value="">Everything</option><option value="queued">Waiting</option><option value="failed">Failed</option><option value="skipped">Not needed</option><option value="sent">Sent</option><option value="delivered">Delivered</option></Select></div>
    <Problem error={retry.error} />
    <Load from={list}>{(l) => <>
      <p className="figures mb-4 text-lg font-semibold">{l.waiting.count === 0 ? 'No message is waiting.' : `${l.waiting.count} waiting, the oldest since ${dayAndTime(l.waiting.oldest!, timeZone)}.`}</p>
      {l.data.length === 0 ? <Empty>No messages. Patients get messages only after they agree under Consent.</Empty> : <>
        <Wide label="Messages table"><table className="table"><thead><tr><th scope="col">Created</th><th scope="col">Message</th><th scope="col">State</th><th scope="col">Attempts</th></tr></thead>
          <tbody>{l.data.map((m) => <tr key={m.id}><td className="whitespace-nowrap">{day(m.createdAt, timeZone)}<br />{clock(m.createdAt, timeZone)}</td><td>{KINDS[m.kind] ?? m.kind}<br /><span className="text-quiet">{m.channel === 'sms' ? 'SMS' : 'Email'}</span></td>
            <td><Status value={m.status === 'skipped' ? 'not_needed' : m.status} />{m.note && <p className="text-sm text-quiet">{note(m.note)}{m.status === 'queued' && `. Next attempt at ${clock(m.nextAttemptAt, timeZone)}`}</p>}
              {m.status === 'failed' && <Button className="mt-2" busy={retry.isPending && retry.variables === m.id} onClick={() => retry.mutate(m.id)}>Send again</Button>}</td><td>{m.attempts}</td></tr>)}</tbody></table></Wide>
        <Pager page={page} info={l.page} onChange={setPage} /></>}
    </>}</Load>
  </>;
}
