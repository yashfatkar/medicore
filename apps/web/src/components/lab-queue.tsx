'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { dayAndTime } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { LabOrder, Page } from '@/lib/types';
import { Results } from './records';
import { Button, Dialog, Empty, Input, Load, PageHead, Pager, Problem, Select, useNotice } from './ui';

const TABS = [['ordered', 'To collect', 'No samples to collect.'], ['collected', 'Waiting for a result', 'No samples are waiting for a result.'], ['resulted', 'Finished', 'No finished orders yet.']] as const;

export function LabQueue() {
  const { timeZone } = useMe();
  const notice = useNotice();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('ordered');
  const [page, setPage] = useState(1);
  const [entering, setEntering] = useState<LabOrder | null>(null);
  const list = useApi<Page<LabOrder>>(`/lab-orders?status=${tab}&page=${page}`);
  const collect = useAction((id: string) => api(`/lab-orders/${id}/collect`, { method: 'POST' }), () => notice('Sample collected. It is now under “Waiting for a result”.'));
  return (
    <>
      <PageHead title="Lab orders" sub="Oldest first. Orders are hidden while a patient’s treatment consent is withdrawn." />
      <div role="group" aria-label="Show" className="mb-6 flex flex-wrap border-b-2 border-ink">
        {TABS.map(([key, label]) => <button key={key} type="button" aria-pressed={tab === key} onClick={() => { setTab(key); setPage(1); collect.reset(); }}
          className={`min-h-11 px-4 font-semibold ${tab === key ? 'bg-ink text-white' : 'hover:bg-floor'}`}>{label}</button>)}
      </div>
      <Problem error={collect.error} />
      <Load from={list}>{(l) => l.data.length === 0 ? <Empty>{TABS.find((t) => t[0] === tab)![2]}</Empty> : <>
        <ul>{l.data.map((o) => (
          <li key={o.id} className="flex flex-wrap items-start justify-between gap-4 border-b border-rule py-4">
            <div><p className="text-lg font-semibold">{o.testName}</p><p>{o.patientName}</p><p className="text-sm text-quiet">Ordered {dayAndTime(o.orderedAt, timeZone)}, code {o.testCode}</p><Results results={o.results} /></div>
            {o.status === 'ordered' && <Button kind="main" busy={collect.isPending && collect.variables === o.id} onClick={() => collect.mutate(o.id)}>Sample collected</Button>}
            {o.status === 'collected' && <Button kind="main" onClick={() => setEntering(o)}>Enter result</Button>}
            {o.status === 'resulted' && <Button onClick={() => setEntering(o)}>Correct result</Button>}
          </li>))}</ul>
        <Pager page={page} info={l.page} onChange={setPage} />
      </>}</Load>
      {entering && <ResultDialog order={entering} onClose={() => setEntering(null)} />}
    </>
  );
}

const number = (t: string) => (/^-?\d+(\.\d+)?$/.test(t.trim()) ? Number(t) : null);
export function ResultDialog({ order, onClose }: { order: LabOrder; onClose: () => void }) {
  const notice = useNotice();
  const replaced = new Set(order.results.map((r) => r.correctsId));
  const current = order.results.find((r) => !replaced.has(r.id));
  const [v, setV] = useState({ labelMrn: '', kind: 'number', value: '', unit: current?.unit ?? '', low: current?.referenceLow?.toString() ?? '', high: current?.referenceHigh?.toString() ?? '' });
  const [checked, setChecked] = useState(false);
  const isNumber = v.kind === 'number';
  const bad = {
    labelMrn: v.labelMrn.trim() ? undefined : 'Type the number from the sample label',
    value: isNumber ? (number(v.value) === null ? 'Enter a number such as 5.2' : undefined) : v.value.trim() ? undefined : 'Enter the result',
    unit: isNumber && !v.unit.trim() ? 'Enter the unit, for example mg/dL' : undefined,
    low: isNumber && v.low && number(v.low) === null ? 'Enter a number, or leave it empty' : undefined,
    high: isNumber && v.high && number(v.high) === null ? 'Enter a number, or leave it empty' : isNumber && v.low && v.high && number(v.high)! < number(v.low)! ? 'Must not be below the low limit' : undefined,
  };
  const save = useAction(() => api(`/lab-orders/${order.id}/results`, { method: 'POST', body: {
    labelMrn: v.labelMrn.trim(), ...(current && { correctsId: current.id }),
    ...(isNumber ? { valueNumeric: number(v.value), unit: v.unit.trim(), ...(v.low && { referenceLow: number(v.low) }), ...(v.high && { referenceHigh: number(v.high) }) } : { valueText: v.value.trim() }),
  } }), () => { notice(current ? 'Correction saved' : 'Result saved'); onClose(); });
  const set = (name: keyof typeof v) => ({ value: v[name], error: checked ? bad[name as keyof typeof bad] : undefined, onChange: (e: { target: { value: string } }) => setV({ ...v, [name]: e.target.value }) });
  return (
    <Dialog title={`${current ? 'Correct' : 'Enter'} result: ${order.testName}`} onClose={onClose}>
      <form noValidate className="space-y-5" onSubmit={(e) => { e.preventDefault(); setChecked(true); if (Object.values(bad).every((b) => !b)) save.mutate(); }}>
        <p className="text-lg">Patient: <strong>{order.patientName}</strong></p>
        {current && <p>The earlier result stays in the record and is marked as replaced.</p>}
        <Input label="Patient number on the sample" hint="Read it from the tube. This stops a result reaching the wrong patient." autoComplete="off" {...set('labelMrn')} />
        <div className="grid gap-5 sm:grid-cols-3">
          <Select label="Result type" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}><option value="number">Number</option><option value="text">Text</option></Select>
          <Input label="Result" autoComplete="off" {...set('value')} />
          {isNumber && <Input label="Unit" autoComplete="off" {...set('unit')} />}
        </div>
        {isNumber && <div className="grid gap-5 sm:grid-cols-3"><Input label="Range from (optional)" {...set('low')} /><Input label="Range to (optional)" {...set('high')} /></div>}
        <Problem error={save.error} />
        <Button type="submit" kind="main" busy={save.isPending}>{current ? 'Save correction' : 'Save result'}</Button>
      </form>
    </Dialog>
  );
}
