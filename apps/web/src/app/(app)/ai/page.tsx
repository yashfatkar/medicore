'use client';
import { useState } from 'react';
import { Button, ConfirmButton, Empty, Input, Load, PageHead, Problem, Select, useNotice } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { dayAndTime } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { One } from '@/lib/types';

interface Data {
  settings: { enabled: boolean; answerPrompt: string | null; summaryPrompt: string | null; agentPrompt: string | null; agentEnabled: boolean; dailyTokens: number; usedToday: number };
  service: { ready: boolean; provider: string; chatModel: string; embedModel: string; prompts: { task: string; version: string; approved: boolean }[] } | null;
  stats: { total: number; answered: number; notFound: number; refused: number; sourcesOnly: number; failed: number; cancelled: number; medianMs: number | null; p90Ms: number | null; helpful: number; notHelpful: number };
  helper: { total: number; approved: number; undone: number; dropped: number; notPossible: number; fromMcp: number };
  comments: { id: string; comment: string | null; createdAt: string; kind: string; prompt: string | null; requestId: string | null }[]; documentsWaiting: number;
}
const seconds = (ms: number | null) => (ms === null ? 'No data' : `${(ms / 1000).toFixed(1)} seconds`);

export default function AiPage() {
  const data = useApi<One<Data>>('/ai/status');
  return <><PageHead title="Assistant settings" sub="Watch the assistant, switch it off, or go back to an older version."><Button busy={data.isFetching} onClick={() => void data.refetch()}>Refresh</Button></PageHead><Load from={data}>{(d) => <Panel d={d.data} />}</Load></>;
}
function Panel({ d }: { d: Data }) {
  const { timeZone } = useMe();
  const notice = useNotice();
  const [tokens, setTokens] = useState(String(d.settings.dailyTokens));
  const save = useAction((body: object) => api('/ai/settings', { method: 'PATCH', body }), () => notice('Setting saved'));
  const share = d.settings.dailyTokens ? Math.round((100 * d.settings.usedToday) / d.settings.dailyTokens) : 100;
  const s = d.stats, answers = s.answered + s.notFound + s.sourcesOnly + s.failed, weak = answers ? Math.round((100 * (s.sourcesOnly + s.failed)) / answers) : 0;
  const warnings = [!d.service && 'The AI service does not answer. People see passages without a written answer.', d.service && !d.service.ready && 'The model is not ready. Check that it is downloaded.', share >= 80 && `${share}% of today’s limit is used.`,
    answers >= 10 && weak > 20 && `${weak}% of the answers could not be written or checked.`, (s.p90Ms ?? 0) > 60_000 && 'Answers are slow: 1 of 10 takes more than a minute.', d.documentsWaiting > 0 && `${d.documentsWaiting} documents wait to be prepared.`].filter(Boolean) as string[];
  const tokenError = /^\d{1,9}$/.test(tokens) ? undefined : 'Enter a whole number';
  return <div className="space-y-10">
    {warnings.length > 0 && <div role="alert" className="border-l-4 border-ink bg-note px-4 py-3"><ul className="space-y-1 font-semibold">{warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
    <Problem error={save.error} />
    <section><h2 className="mb-2">The assistant is {d.settings.enabled ? 'on' : 'off'}</h2>
      <p className="mb-3">{d.settings.enabled ? 'Everybody can ask questions.' : 'Nobody can use it. All other pages work as usual.'}</p>
      {d.settings.enabled ? <ConfirmButton question="Switch the assistant off for everybody?" confirm="Yes, switch off" busy={save.isPending} onConfirm={() => save.mutate({ enabled: false })}>Switch off</ConfirmButton> : <Button kind="main" busy={save.isPending} onClick={() => save.mutate({ enabled: true })}>Switch on</Button>}</section>
    <section><h2 className="mb-2">The appointment helper is {d.settings.enabled && d.settings.agentEnabled ? 'on' : 'off'}</h2>
      <p className="mb-3">It prepares changes of appointments, and a person approves each one. Switching it off also stops approvals and programs that connect with MCP.</p>
      {d.settings.agentEnabled ? <ConfirmButton question="Switch the helper off for everybody?" confirm="Yes, switch the helper off" busy={save.isPending} onConfirm={() => save.mutate({ agentEnabled: false })}>Switch helper off</ConfirmButton> : <Button busy={save.isPending} onClick={() => save.mutate({ agentEnabled: true })}>Switch helper on</Button>}</section>
    <section><h2 className="mb-2">Model</h2>{d.service ? <p>{d.service.provider === 'mock' ? <><strong>Test mode.</strong> Answers are copied sentences, not written by a real model.</> : <><strong>{d.service.chatModel}</strong>, search with {d.service.embedModel}</>}</p> : <p>Not known while the service does not answer.</p>}</section>
    <section><h2 className="mb-3">Instructions for the model</h2>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-3">{([['answer', 'answerPrompt', 'Answers'], ['summary', 'summaryPrompt', 'Patient overview'], ['agent', 'agentPrompt', 'Appointment helper']] as const).map(([task, key, label]) => (
        <Select key={task} label={label} disabled={!d.service || save.isPending} value={d.settings[key] ?? ''} onChange={(e) => save.mutate({ [key]: e.target.value || null })}>
          <option value="">Approved version{d.service && ` (${d.service.prompts.find((x) => x.task === task && x.approved)?.version})`}</option>
          {d.service?.prompts.filter((x) => x.task === task).map((x) => <option key={x.version} value={x.version}>Always {x.version}</option>)}</Select>))}</div></section>
    <section><h2 className="mb-1">Daily limit</h2><p className="figures mb-3">{d.settings.usedToday.toLocaleString('en-IN')} of {d.settings.dailyTokens.toLocaleString('en-IN')} tokens used today ({share}%). A token is about three quarters of a word.</p>
      <form className="flex max-w-sm items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (!tokenError) save.mutate({ dailyTokens: Number(tokens) }); }}><div className="grow"><Input label="Tokens for each day" inputMode="numeric" value={tokens} error={tokenError} onChange={(e) => setTokens(e.target.value)} /></div><Button type="submit" busy={save.isPending} className="self-end">Save limit</Button></form></section>
    <section><h2 className="mb-3">Last 7 days</h2>
      {s.total === 0 ? <Empty>Nobody has used the assistant yet.</Empty> : <table className="table max-w-xl"><caption className="sr-only">Use of the assistant in the last 7 days</caption><tbody>
        {([['Requests', s.total], ['Answered with a source', s.answered], ['No answer in the documents', s.notFound], ['Refused for safety', s.refused], ['Passages only', s.sourcesOnly], ['Failed', s.failed], ['Stopped by the person', s.cancelled], ['Middle answer time', seconds(s.medianMs)], ['9 of 10 answers within', seconds(s.p90Ms)], ['Marked as right', s.helpful], ['Marked as wrong', s.notHelpful]] as const)
          .map(([k, x]) => <tr key={k}><th scope="row" className="!border-b !border-rule font-normal">{k}</th><td className="font-semibold">{x}</td></tr>)}</tbody></table>}</section>
    <section><h2 className="mb-3">Helper, last 7 days</h2><table className="table max-w-xl"><caption className="sr-only">Use of the appointment helper in the last 7 days</caption><tbody>
      {([['Helper requests', d.helper.total], ['Approved by a person', d.helper.approved], ['Undone afterwards', d.helper.undone], ['Not approved', d.helper.dropped], ['Not possible or refused', d.helper.notPossible], ['From other programs (MCP)', d.helper.fromMcp]] as const)
        .map(([k, x]) => <tr key={k}><th scope="row" className="!border-b !border-rule font-normal">{k}</th><td className="font-semibold">{x}</td></tr>)}</tbody></table></section>
    <section><h2 className="mb-3">Marked as wrong</h2>{d.comments.length === 0 ? <Empty>No complaints.</Empty> : <ul className="border-t border-rule">{d.comments.map((c) => <li key={c.id} className="border-b border-rule py-3"><p>{c.comment ?? 'No comment'}</p><p className="text-sm text-quiet">{c.kind === 'answer' ? 'Answer' : 'Patient overview'}, {dayAndTime(c.createdAt, timeZone)}, {c.prompt ?? 'no model used'}, reference {c.requestId}</p></li>)}</ul>}</section>
  </div>;
}
