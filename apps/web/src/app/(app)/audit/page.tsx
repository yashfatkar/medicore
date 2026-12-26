'use client';
import { useState } from 'react';
import { Empty, Load, PageHead, Pager, Select, Status, Wide } from '@/components/ui';
import { useApi } from '@/lib/data';
import { clock, day } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { AuditEntry, Page } from '@/lib/types';

const REASONS: Record<string, string> = {
  no_sharing_consent: 'No consent to share',
  no_ai_consent: 'No consent for AI',
  no_relationship: 'Not in this person’s care', no_active_consent: 'No treatment consent', role_not_allowed: 'Role not allowed',
  patient_not_in_hospital: 'Unknown patient', not_found_in_hospital: 'Unknown record', not_encounter_doctor: 'Not the doctor of the visit',
  not_appointment_doctor: 'Not the doctor of the appointment', not_prescriber: 'Not the prescribing doctor', not_ordering_doctor: 'Not the ordering doctor', draft_invoice: 'Bill not issued yet',
};
const THINGS: Record<string, string> = { ops: 'system status', agent: 'appointment helper', mcp: 'another program (MCP)', encounter: 'visit', exchange: 'record exchange', ai: 'assistant settings', time_off: 'leave', schedule: 'working hours', auth: 'account', waitlist: 'waiting list', invoice: 'bill', provider: 'doctor', lab_order: 'lab order', lab_result: 'lab result', audit: 'audit log', availability: 'free times' };
const VERBS: Record<string, string> = { tool: 'Step of', continue: 'Answered', undo: 'Undid a change of', cancel: 'Stopped', create_undo: 'Undid new', reschedule_undo: 'Undid move of', join_undo: 'Undid joining', list: 'Viewed list', read: 'Opened', create: 'Created', update: 'Changed', replace: 'Changed', delete: 'Removed', status: 'Changed status', start: 'Started', me: 'Opened', queue: 'Viewed list', read_outside: 'Asked another hospital', retry: 'Sent again', ask: 'Asked', overview: 'Patient overview by', approve: 'Approved', change: 'Changed', withdraw: 'Withdrew', settings: 'Changed' };
/** "encounter.read" becomes "Opened: visit". */
const words = (action: string) => {
  const [thing = '', verb = ''] = action.split('.');
  const v = VERBS[verb] ?? verb.charAt(0).toUpperCase() + verb.slice(1).replace(/_/g, ' ');
  return `${v}: ${THINGS[thing] ?? thing.replace(/_/g, ' ')}`;
};

export default function AuditPage() {
  const { timeZone } = useMe();
  const [outcome, setOutcome] = useState('');
  const [page, setPage] = useState(1);
  const list = useApi<Page<AuditEntry>>(`/audit-logs?page=${page}&pageSize=25${outcome && `&outcome=${outcome}`}`);
  return <>
    <PageHead title="Audit log" sub="Who opened or changed what. Entries cannot be edited or deleted." />
    <div className="mb-6 max-w-xs"><Select label="Show" value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }}><option value="">Everything</option><option value="denied">Refused only</option><option value="failed">Failed logins</option><option value="allowed">Allowed only</option></Select></div>
    <Load from={list}>{(l) => l.data.length === 0 ? <Empty>No entries.</Empty> : <>
      <Wide label="Audit table"><table className="table text-sm">
        <thead><tr><th scope="col">Time</th><th scope="col">Person</th><th scope="col">Action</th><th scope="col">Result</th></tr></thead>
        <tbody>{l.data.map((a) => <tr key={a.id}><td className="whitespace-nowrap">{day(a.createdAt, timeZone)}<br />{clock(a.createdAt, timeZone)}</td><td>{a.actor ?? 'MediCore (automatic)'}</td><td>{words(a.action)}</td><td><Status value={a.outcome} />{a.reason && <><br />{REASONS[a.reason] ?? a.reason}</>}</td></tr>)}</tbody>
      </table></Wide>
      <Pager page={page} info={l.page} onChange={setPage} />
    </>}</Load>
  </>;
}
