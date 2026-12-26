'use client';
import { useState, type ReactNode } from 'react';
import { Button, Empty, Input, Load, PageHead, Wide } from '@/components/ui';
import { useApi, type Loaded } from '@/lib/data';
import { addDays, todayIn } from '@/lib/format';
import { reasonText, type Cell, type Group, type Labs, type Population, type Quality, type Utilization, type Waits } from '@/lib/reports';
import { useMe } from '@/lib/session';
import type { One } from '@/lib/types';

export default function ReportsPage() {
  const today = todayIn(useMe().timeZone);
  const [p, setP] = useState({ from: addDays(today, -29), to: today });
  const days = (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 + 1;
  const error = !(days >= 1) ? 'Must not be before the first day' : days > 92 ? 'Choose at most 92 days' : undefined;
  return <>
    <PageHead title="Reports" sub="How the hospital runs. These numbers are not medical advice." />
    <div className="mb-8 flex flex-wrap items-end gap-4">
      <Input label="First day" type="date" value={p.from} onChange={(e) => setP({ ...p, from: e.target.value })} />
      <Input label="Last day" type="date" value={p.to} error={error} onChange={(e) => setP({ ...p, to: e.target.value })} />
      <div className="flex gap-2 self-end">{[7, 30, 90].map((n) => <Button key={n} aria-pressed={p.to === today && days === n} onClick={() => setP({ from: addDays(today, 1 - n), to: today })}>{n} days</Button>)}</div>
    </div>
    {!error && <Reports query={`from=${p.from}&to=${p.to}`} />}
  </>;
}

function Reports({ query }: { query: string }) {
  const use = useApi<One<Utilization>>(`/reports/utilization?${query}`);
  const waits = useApi<One<Waits>>(`/reports/wait-times?${query}`);
  const labs = useApi<One<Labs>>(`/reports/lab-turnaround?${query}`);
  const people = useApi<One<Population>>(`/reports/population?${query}`);
  return (
    <div className="space-y-12">
      <Report title="How full the doctors’ days are" about="Booked time as a share of working hours, without leave. Uses the working hours that are set today." from={use}>{(d) => <>
        <Headline>{d.usedPercent === null ? 'No working hours in this period' : `${d.usedPercent}% of working time was booked.`}{d.noShowPercent !== null && ` ${d.noShowPercent}% of patients did not come.`}</Headline>
        <Bars caption="Booked share of working hours for each doctor" columns={['Doctor', 'Booked', 'Working hours', 'Lost to no-shows']} max={100}
          rows={d.doctors.map((x) => ({ name: x.name, value: x.usedPercent, label: x.usedPercent === null ? 'No working hours' : `${x.usedPercent}%`, more: [hours(x.availableMinutes), hours(x.noShowMinutes)] }))} />
      </>}</Report>

      <Report title="Waiting time" about="From check-in to the start of the visit." from={waits}>{(d) => d.minutes ? <>
        <Headline>Half of the patients waited {d.minutes.median} minutes or less. 9 of 10 waited {d.minutes.p90} minutes or less.</Headline>
        <Spread caption="Waiting time in minutes for each doctor" first="Doctor" unit="min" count="Visits" groups={d.groups} />
      </> : <Empty>No visits with a check-in time in this period.</Empty>}</Report>

      <Report title="Lab results" about="From the doctor’s order to the first result." from={labs}>{(d) => d.hours ? <>
        <Headline>Half of the results were ready in {d.hours.median} hours or less.{d.waiting > 0 && ` ${d.waiting} ${d.waiting === 1 ? 'order has' : 'orders have'} no result yet.`}</Headline>
        <Spread caption="Hours from order to result for each test" first="Test" unit="h" count="Results" groups={d.groups} />
      </> : <Empty>{d.waiting ? `${d.waiting} orders have no result yet.` : 'No lab orders in this period.'}</Empty>}</Report>

      <Report title="Patients seen" about="Small groups are hidden, so that nobody can be recognised." from={people}>{(d) => d.total === 0 ? <Empty>No patients were seen in this period.</Empty> : d.total === null ? <Empty>Fewer than {d.smallestGroup} patients were seen. The details are hidden to protect them.</Empty> : <>
        <Headline>{d.total} different patients had a visit.</Headline>
        <div className="grid gap-8 lg:grid-cols-2"><Cells caption="Patients by age" first="Age" cells={d.ages} total={d.total} small={d.smallestGroup} /><Cells caption="Patients by sex" first="Sex" cells={d.sexes} total={d.total} small={d.smallestGroup} /></div>
      </>}</Report>
    </div>
  );
}

const hours = (minutes: number) => `${(minutes / 60).toFixed(minutes % 60 ? 1 : 0)} h`;
const amount = (n: number, unit: string) => (n === 0 ? `Under 0.1 ${unit}` : `${n} ${unit}`);
const Headline = ({ children }: { children: ReactNode }) => <p className="figures mb-4 max-w-prose text-lg font-semibold">{children}</p>;

function Report<T extends { dataQuality: Quality }>({ title, about, from, children }: { title: string; about: string; from: Loaded<One<T>>; children: (data: T) => ReactNode }) {
  return <section><h2>{title}</h2><p className="mb-4 text-quiet">{about}</p>
    <Load from={from}>{({ data }) => <>{children(data)}<LeftOut quality={data.dataQuality} /></>}</Load></section>;
}
function LeftOut({ quality: q }: { quality: Quality }) {
  const n = q.received - q.used;
  if (n <= 0) return null;
  return <p className="mt-3 text-sm text-quiet">{n} {n === 1 ? 'record was' : 'records were'} left out: {Object.entries(q.excluded).map(([r, c]) => `${reasonText(r).toLowerCase()} (${c})`).join(', ')}.</p>;
}

/** Bars inside a real table: every value can be read as text, also by a screen reader. */
function Bars({ caption, columns, rows, max }: { caption: string; columns: string[]; max: number; rows: { name: string; value: number | null; label: string; tick?: number; more: string[] }[] }) {
  return (
    <Wide label="Report table"><table className="table">
      <caption className="sr-only">{caption}</caption>
      <thead><tr>{columns.map((c, i) => <th key={c} scope="col" className={i === 1 ? 'w-2/5 min-w-44' : ''}>{c}</th>)}</tr></thead>
      <tbody>{rows.map((r, n) => (
        <tr key={n}><td className="first-letter:uppercase">{r.name}</td>
          <td><span>{r.label}</span>{r.value !== null && <span aria-hidden className="relative mt-1 block h-3 bg-floor">
            <span className="absolute inset-y-0 left-0 rounded-r bg-line" style={{ width: `${Math.min(100, (100 * r.value) / (max || 1))}%` }} />
            {r.tick !== undefined && <span className="absolute -inset-y-0.5 w-0.5 bg-ink" style={{ left: `calc(${Math.min(100, (100 * r.tick) / (max || 1))}% - 2px)` }} />}
          </span>}</td>
          {r.more.map((m, i) => <td key={i}>{m}</td>)}</tr>))}</tbody>
    </table></Wide>
  );
}
function Spread({ caption, first, unit, count, groups }: { caption: string; first: string; unit: string; count: string; groups: Group[] }) {
  return <><Bars caption={caption} columns={[first, 'Half were within', '9 of 10 were within', 'Longest', count]} max={Math.max(...groups.map((g) => g.p90))}
    rows={groups.map((g) => ({ name: g.name, value: g.median, tick: g.p90, label: amount(g.median, unit), more: [amount(g.p90, unit), amount(g.longest, unit), String(g.count)] }))} />
  <p className="mt-2 text-sm text-quiet">The bar shows half of them. The dark line marks 9 of 10.</p></>;
}
function Cells({ caption, first, cells, total, small }: { caption: string; first: string; cells: Cell[]; total: number; small: number }) {
  return <Bars caption={caption} columns={[first, 'Patients']} max={total}
    rows={cells.map((c) => ({ name: c.name, value: c.count, label: c.hidden ? `Fewer than ${small}, or hidden to protect them` : String(c.count), more: [] }))} />;
}
