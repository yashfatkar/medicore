'use client';
import { useState } from 'react';
import { api, idempotencyKeys } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { day, money, toPaise } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Invoice, Page } from '@/lib/types';
import { Button, ConfirmButton, Dialog, Empty, Input, Load, Pager, Problem, Status, useNotice } from './ui';

export function Invoices({ patientId }: { patientId: string }) {
  const { role, timeZone } = useMe();
  const staff = role === 'billing_officer';
  const notice = useNotice();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [paying, setPaying] = useState<Invoice | null>(null);
  const list = useApi<Page<Invoice>>(`/patients/${patientId}/invoices?pageSize=10&page=${page}`);
  const issue = useAction((id: string) => api(`/invoices/${id}/issue`, { method: 'POST' }), () => notice('Bill issued'));
  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><h2>Bills</h2>{staff && <Button kind="main" onClick={() => setCreating(true)}>Create bill</Button>}</div>
      <Problem error={issue.error} />
      <Load from={list}>{(l) => l.data.length === 0 ? <Empty>No bills{staff ? ' for this patient yet' : ' to show'}.</Empty> : <>
        <ul className="border-t border-rule">{l.data.map((i) => (
          <li key={i.id} className="border-b border-rule py-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-5">
              <p className="flex flex-wrap items-baseline gap-x-4"><strong className="text-lg">{i.number}</strong><span className="text-quiet">{day(i.issuedAt ?? i.createdAt, timeZone)}</span><Status value={i.status} /></p>
              <p className="figures text-2xl font-bold">{money(i.totalPaise)}</p>
            </div>
            <ul className="mt-2">{i.lines.map((x, n) => <li key={n} className="figures flex justify-between gap-4 sm:max-w-md"><span>{x.description}{x.quantity > 1 && ` (${x.quantity} at ${money(x.unitPricePaise)})`}</span><span>{money(x.totalPaise)}</span></li>)}</ul>
            {i.status === 'issued' && <p className="figures mt-2 font-semibold">{i.paidPaise > 0 && `Paid ${money(i.paidPaise)}. `}Still to pay: {money(i.totalPaise - i.paidPaise)}</p>}
            {staff && <div className="mt-3 flex gap-2">
              {i.status === 'draft' && <ConfirmButton question="Issue this bill? It cannot be changed afterwards." confirm="Issue bill" busy={issue.isPending} onConfirm={() => issue.mutate(i.id)}>Issue bill</ConfirmButton>}
              {i.status === 'issued' && <Button kind="main" onClick={() => setPaying(i)}>Record payment</Button>}
            </div>}
          </li>))}</ul>
        <Pager page={page} info={l.page} onChange={setPage} />
      </>}</Load>
      {creating && <CreateBill patientId={patientId} onClose={() => setCreating(false)} />}
      {paying && <RecordPayment invoice={paying} onClose={() => setPaying(null)} />}
    </section>
  );
}

function CreateBill({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const notice = useNotice();
  const [lines, setLines] = useState([{ description: '', quantity: '1', price: '' }]);
  const [checked, setChecked] = useState(false);
  const [keyFor] = useState(idempotencyKeys);
  const problems = lines.map((l) => ({
    description: l.description.trim() ? undefined : 'Say what this is for',
    quantity: /^[1-9]\d{0,2}$/.test(l.quantity) ? undefined : 'Enter 1 to 999',
    price: toPaise(l.price) === null ? 'Enter an amount such as 500 or 499.50' : undefined,
  }));
  const valid = problems.every((p) => !p.description && !p.quantity && !p.price);
  const total = valid ? lines.reduce((sum, l) => sum + Number(l.quantity) * toPaise(l.price)!, 0) : null;
  const save = useAction(() => {
    const body = { patientId, lines: lines.map((l) => ({ description: l.description.trim(), quantity: Number(l.quantity), unitPricePaise: toPaise(l.price)! })) };
    return api('/invoices', { method: 'POST', body, idempotencyKey: keyFor(body) });
  }, () => { notice('Draft bill created'); onClose(); });
  const set = (n: number, part: object) => setLines(lines.map((l, i) => (i === n ? { ...l, ...part } : l)));
  return (
    <Dialog title="Create bill" onClose={onClose}>
      <form noValidate className="space-y-5" onSubmit={(e) => { e.preventDefault(); setChecked(true); if (valid) save.mutate(); }}>
        {lines.map((l, n) => (
          <fieldset key={n} className="grid gap-3 border-b border-rule pb-5 sm:grid-cols-[1fr_6rem_9rem]">
            <legend className="mb-1 font-bold">Item {n + 1}</legend>
            <Input label="Description" maxLength={200} value={l.description} error={checked ? problems[n]!.description : undefined} onChange={(e) => set(n, { description: e.target.value })} />
            <Input label="Quantity" inputMode="numeric" value={l.quantity} error={checked ? problems[n]!.quantity : undefined} onChange={(e) => set(n, { quantity: e.target.value })} />
            <Input label="Price each (₹)" inputMode="decimal" value={l.price} error={checked ? problems[n]!.price : undefined} onChange={(e) => set(n, { price: e.target.value })} />
            {lines.length > 1 && <Button className="justify-self-start" onClick={() => setLines(lines.filter((_, i) => i !== n))}>Remove item {n + 1}</Button>}
          </fieldset>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button disabled={lines.length >= 20} onClick={() => { setLines([...lines, { description: '', quantity: '1', price: '' }]); setChecked(false); }}>Add another item</Button>
          <p className="figures text-xl font-bold">Total {total === null ? '–' : money(total)}</p>
        </div>
        <Problem error={save.error} />
        <Button type="submit" kind="main" busy={save.isPending}>Create draft bill</Button>
      </form>
    </Dialog>
  );
}

function RecordPayment({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const notice = useNotice();
  const due = invoice.totalPaise - invoice.paidPaise;
  const [amount, setAmount] = useState((due / 100).toFixed(2));
  const [reference, setReference] = useState('');
  const [checked, setChecked] = useState(false);
  const [keyFor] = useState(idempotencyKeys);
  const paise = toPaise(amount);
  const amountError = !paise ? 'Enter an amount such as 500 or 499.50' : paise > due ? `Only ${money(due)} is due` : undefined;
  const referenceError = reference.trim().length < 3 ? 'Enter the receipt number, at least 3 characters' : undefined;
  const pay = useAction(() => {
    const body = { amountPaise: paise!, reference: reference.trim() };
    return api(`/invoices/${invoice.id}/payments`, { method: 'POST', body, idempotencyKey: keyFor(body) });
  }, () => { notice('Payment recorded'); onClose(); });
  return (
    <Dialog title={`Record payment for ${invoice.number}`} onClose={onClose}>
      <form noValidate className="max-w-sm space-y-5" onSubmit={(e) => { e.preventDefault(); setChecked(true); if (!amountError && !referenceError) pay.mutate(); }}>
        <p>Training payment only. Do not enter card or bank details.</p>
        <Input label="Amount (₹)" inputMode="decimal" value={amount} error={checked ? amountError : undefined} hint={`${money(due)} is due`} onChange={(e) => setAmount(e.target.value)} />
        <Input label="Receipt number" maxLength={100} value={reference} error={checked ? referenceError : undefined} onChange={(e) => setReference(e.target.value)} />
        <Problem error={pay.error} />
        <Button type="submit" kind="main" busy={pay.isPending}>Record payment</Button>
      </form>
    </Dialog>
  );
}
