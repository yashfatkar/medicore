'use client';
import { useState } from 'react';
import { Button, ConfirmButton, Dialog, Empty, Input, Load, PageHead, Pager, Problem, Select, TextArea, useNotice } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { day, plainDate } from '@/lib/format';
import { ROLES } from '@/lib/roles';
import { useMe } from '@/lib/session';
import type { One, Page, Role } from '@/lib/types';

interface Doc { id: string; title: string; source: string; audience: Role[]; version: number; status: string; retainUntil: string | null; updatedAt: string; indexNote: string | null; approvedBy: string | null; ready: boolean; passages: number; flagged: number }
type Full = Doc & { body: string; flaggedPassages: { heading: string; text: string }[] };
const ALL = Object.keys(ROLES) as Role[];
const who = (a: Role[]) => (a.length === ALL.length ? 'Everybody' : ALL.filter((r) => a.includes(r)).map((r) => ROLES[r].label).join(', '));

export default function DocumentsPage() {
  const { timeZone } = useMe();
  const notice = useNotice();
  const [status, setStatus] = useState('approved');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const list = useApi<Page<Doc>>(`/documents?status=${status}&page=${page}`);
  const withdraw = useAction((id: string) => api(`/documents/${id}/withdraw`, { method: 'POST' }), () => notice('Document withdrawn. The assistant no longer uses it.'));
  return <>
    <PageHead title="Documents" sub="The assistant answers only from these approved texts. Never add patient data."><Button busy={list.isFetching} onClick={() => void list.refetch()}>Refresh</Button><Button kind="main" onClick={() => setOpen('new')}>Add document</Button></PageHead>
    <div className="mb-6 max-w-xs"><Select label="Show" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="approved">In use</option><option value="withdrawn">Withdrawn</option></Select></div>
    <Problem error={withdraw.error} />
    <Load from={list}>{(l) => l.data.length === 0 ? <Empty>{status === 'approved' ? 'No documents yet. Until you add one, the assistant finds no answers.' : 'No withdrawn documents.'}</Empty> : <>
      <ul className="border-t border-rule">{l.data.map((d) => (
        <li key={d.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-rule py-4">
          <div className="min-w-0"><p className="text-lg font-semibold">{d.title}</p><p>{d.source}, version {d.version}</p><p className="text-quiet">For: {who(d.audience)}</p>
            <p className="text-sm text-quiet">Approved by {d.approvedBy ?? 'unknown'}, {day(d.updatedAt, timeZone)}{d.retainUntil && `. Used until ${plainDate(d.retainUntil)}`}</p>
            {status === 'approved' && (!d.ready ? <p className="font-semibold">Being prepared. The assistant cannot use it yet.</p> : d.passages === 0 ? <p className="font-semibold text-stop">No usable text. Please change the document.</p> : null)}
            {d.flagged > 0 && <p className="font-semibold text-stop">{d.flagged} {d.flagged === 1 ? 'passage looks' : 'passages look'} like hidden instructions and {d.flagged === 1 ? 'is' : 'are'} not used.</p>}</div>
          {status === 'approved' && <div className="flex flex-wrap gap-2"><Button onClick={() => setOpen(d.id)} aria-label={`Open ${d.title}`}>Open</Button><ConfirmButton question="Stop using this document?" confirm="Yes, withdraw" busy={withdraw.isPending} onConfirm={() => withdraw.mutate(d.id)}>Withdraw</ConfirmButton></div>}
        </li>))}</ul><Pager page={page} info={l.page} onChange={setPage} /></>}</Load>
    {open === 'new' && <Edit onClose={() => setOpen(null)} />}
    {open && open !== 'new' && <Existing id={open} onClose={() => setOpen(null)} />}
  </>;
}
function Existing({ id, onClose }: { id: string; onClose: () => void }) {
  const doc = useApi<One<Full>>(`/documents/${id}`);
  return doc.data ? <Edit doc={doc.data.data} onClose={onClose} /> : <Dialog title="Document" onClose={onClose}><Load from={doc}>{() => null}</Load></Dialog>;
}
function Edit({ doc, onClose }: { doc?: Full; onClose: () => void }) {
  const notice = useNotice();
  const [v, setV] = useState({ title: doc?.title ?? '', source: doc?.source ?? '', body: doc?.body ?? '', retainUntil: doc?.retainUntil ?? '' });
  const [audience, setAudience] = useState<Role[]>(doc?.audience ?? []);
  const [checked, setChecked] = useState(false);
  const bad = { title: v.title.trim() ? undefined : 'Enter a title', source: v.source.trim() ? undefined : 'Say where the text comes from', body: v.body.trim().length >= 20 ? undefined : 'Write at least 20 characters', audience: audience.length ? undefined : 'Choose at least one group' };
  const save = useAction(() => api(doc ? `/documents/${doc.id}` : '/documents', { method: doc ? 'PUT' : 'POST', body: { title: v.title, source: v.source, body: v.body, audience, retainUntil: v.retainUntil || null } }), () => { notice('Document approved. It will be ready in a moment.'); onClose(); });
  const set = (k: keyof typeof v) => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value }) });
  return (
    <Dialog title={doc ? `Change ${doc.title}` : 'Add document'} onClose={onClose}>
      <form noValidate className="space-y-5" onSubmit={(e) => { e.preventDefault(); setChecked(true); if (Object.values(bad).every((b) => !b)) save.mutate(); }}>
        {doc?.flaggedPassages.map((f, n) => <div key={n} className="border-l-4 border-stop bg-stop-soft px-4 py-3"><p className="font-semibold">Not used, because it looks like an instruction to the assistant:</p><p className="whitespace-pre-wrap">{f.text}</p></div>)}
        <Input label="Title" maxLength={200} error={checked ? bad.title : undefined} {...set('title')} />
        <Input label="Source" hint="For example: Policy P-12, 2026" maxLength={200} error={checked ? bad.source : undefined} {...set('source')} />
        <fieldset><legend className="mb-1 font-semibold">Who may read it</legend>
          <div className="grid gap-2 sm:grid-cols-2">{ALL.map((r) => <label key={r} className="flex items-center gap-2"><input type="checkbox" className="size-5 accent-line" checked={audience.includes(r)} onChange={(e) => setAudience(e.target.checked ? [...audience, r] : audience.filter((x) => x !== r))} />{ROLES[r].label}</label>)}</div>
          {checked && bad.audience && <p className="mt-1 font-semibold text-stop">{bad.audience}</p>}</fieldset>
        <TextArea label="Text" hint="Start each section with # and a heading, then an empty line." rows={12} maxLength={80_000} error={checked ? bad.body : undefined} {...set('body')} />
        <Input label="Use until (optional)" type="date" {...set('retainUntil')} />
        <Problem error={save.error} />
        <Button type="submit" kind="main" busy={save.isPending}>{doc ? 'Approve change' : 'Approve document'}</Button>
      </form>
    </Dialog>
  );
}
