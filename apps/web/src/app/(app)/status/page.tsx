'use client';
import { Button, Empty, Load, PageHead, Wide } from '@/components/ui';
import { useApi } from '@/lib/data';
import { dayAndTime } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { One } from '@/lib/types';

interface Alert { id: string; rule: string; level: 'warning' | 'critical'; value: number; threshold: number; action: string | null; openedAt: string; resolvedAt: string | null; wholeSystem: boolean; person: string | null }
interface State {
  alerts: Alert[]; requests: { area: string; requests: number; errors: number; averageMs: number; slowestMs: number }[]; queues: { name: string; waiting: number; oldest: string | null }[];
  ai: { uses: number; fallbacks: number; failed: number; foundNothing: number; medianMs: number | null; p90Ms: number | null; tokens: number }; tools: { name: string; used: number; failed: number }[];
  backups: { lastBackup: string | null; lastRestoreCheck: string | null };
}
/** What it means, and what to do first. The runbook in docs/operations.md has the rest. */
const RULES: Record<string, [string, string, (n: number) => string]> = {
  api_errors: ['Many requests fail', 'Look at the logs with a request id. Did a new version start just now?', (n) => `${n}% of requests`],
  denied_access: ['One person is refused very often', 'Look at the audit log. If it is not a mistake, switch the account off under Staff.', (n) => `${n} attempts in 10 minutes`],
  messages_late: ['Messages to patients are late', 'Check the message provider. Nothing is lost; the system tries again by itself.', (n) => `${n} minutes`],
  exchange_late: ['Records for the other hospital are late', 'Check the connection to the other hospital.', (n) => `${n} minutes`],
  ai_fallback: ['The assistant often shows only passages', 'Is the AI service or its model running? Everything else works.', (n) => `${n}% of questions`],
  ai_finds_nothing: ['The assistant often finds nothing', 'Are documents missing, withdrawn or expired?', (n) => `${n}% of questions`],
  ai_slow: ['The assistant is slow', 'Is the model machine overloaded?', (n) => `${Math.round(n / 1000)} seconds`],
  ai_cost: ['The assistant uses much of its daily limit', 'Look for unusual use. At 100% the assistant stops until tomorrow.', (n) => `${n}% used`],
  agent_tools_fail: ['Steps of the appointment helper often fail', 'Was the prompt or the model changed?', (n) => `${n}% of steps`],
  agent_runaway: ['The appointment helper runs in circles', 'Go back to an older prompt under Assistant settings. Then switch the helper on again.', (n) => `${n} times in 15 minutes`],
  backup_old: ['There is no new backup', 'Look at the logs of the backup job.', (n) => `${n} hours`],
  data_problem: ['Records do not fit together', 'Stop changes and look at the data check in the runbook.', (n) => `${n} records`],
};
const QUEUES: Record<string, string> = { messages: 'Messages to patients', exchanges: 'Records for other hospitals', approvals: 'Proposals that wait for a person' };
const Fact = ({ k, children }: { k: string; children: React.ReactNode }) => <div className="flex justify-between gap-6 border-t border-rule py-2"><dt>{k}</dt><dd className="figures text-right font-semibold">{children}</dd></div>;

export default function StatusPage() {
  const { timeZone } = useMe(), state = useApi<One<State>>('/ops/status');
  const at = (t: string | null) => (t ? dayAndTime(t, timeZone) : 'Never');
  return <>
    <PageHead title="System status" sub="Alerts, queues and numbers. There is no patient data here."><Button busy={state.isFetching} onClick={() => void state.refetch()}>Refresh</Button></PageHead>
    <Load from={state}>{({ data: d }) => {
      const open = d.alerts.filter((a) => !a.resolvedAt), old = d.alerts.filter((a) => a.resolvedAt);
      return <div className="space-y-9">
        <section><h2 className="mb-3">{open.length === 0 ? 'No open alerts' : open.length === 1 ? '1 open alert' : `${open.length} open alerts`}</h2>
          <ul className="space-y-4">{open.map((a) => { const r = RULES[a.rule] ?? [a.rule, '', String]; return <li key={a.id} className={`border-l-8 px-5 py-4 ${a.level === 'critical' ? 'border-stop bg-stop-soft' : 'border-line bg-note'}`}>
            <h3 className="text-lg font-semibold">{a.level === 'critical' ? 'Urgent: ' : ''}{r[0]}</h3>
            <p>{r[2](a.value)}, limit {r[2](a.threshold)}. Since {at(a.openedAt)}.{a.person && ` Account: ${a.person}.`}{a.wholeSystem && ' Whole system.'}</p>
            {a.action === 'helper_switched_off' && <p className="font-semibold">The system has switched the helper off by itself. Booking on the pages works as usual.</p>}<p className="mt-1">{r[1]}</p></li>; })}</ul></section>
        <div className="grid gap-9 lg:grid-cols-2">
          <section><h2 className="mb-3">Waiting now</h2><dl>{d.queues.map((q) => <Fact key={q.name} k={QUEUES[q.name] ?? q.name}>{q.waiting}{q.oldest && <span className="block font-normal text-quiet">oldest since {at(q.oldest)}</span>}</Fact>)}</dl></section>
          <section><h2 className="mb-3">Backups</h2><dl><Fact k="Last backup">{at(d.backups.lastBackup)}</Fact><Fact k="Last successful restore check">{at(d.backups.lastRestoreCheck)}</Fact></dl></section>
          <section><h2 className="mb-3">Assistant and helper, last 24 hours</h2><dl><Fact k="Uses">{d.ai.uses}</Fact><Fact k="Only passages shown">{d.ai.fallbacks}</Fact><Fact k="Failed">{d.ai.failed}</Fact><Fact k="Nothing found">{d.ai.foundNothing}</Fact>
            <Fact k="Time: middle and slow">{d.ai.medianMs === null ? 'No use yet' : `${d.ai.medianMs} ms, ${d.ai.p90Ms} ms`}</Fact><Fact k="Tokens">{d.ai.tokens.toLocaleString('en-IN')}</Fact></dl></section>
          <section><h2 className="mb-3">Steps of the helper, last 24 hours</h2>{d.tools.length === 0 ? <Empty>The helper was not used.</Empty> : <dl>{d.tools.map((t) => <Fact key={t.name} k={t.name.replaceAll('_', ' ')}>{t.used}{t.failed > 0 && `, ${t.failed} failed`}</Fact>)}</dl>}</section>
        </div>
        <section><h2 className="mb-3">Requests, last hour</h2>{d.requests.length === 0 ? <Empty>No requests yet. The numbers arrive every 15 seconds.</Empty> : <Wide label="Requests table"><table className="table"><thead><tr><th scope="col">Area</th><th scope="col">Requests</th><th scope="col">Errors</th><th scope="col">Average</th><th scope="col">Slowest</th></tr></thead>
          <tbody>{d.requests.map((r) => <tr key={r.area}><td>{r.area}</td><td>{r.requests}</td><td>{r.errors}</td><td>{r.averageMs} ms</td><td>{r.slowestMs} ms</td></tr>)}</tbody></table></Wide>}</section>
        {old.length > 0 && <section><h2 className="mb-3">Closed alerts, last 7 days</h2><ul>{old.map((a) => <li key={a.id} className="border-t border-rule py-2">{RULES[a.rule]?.[0] ?? a.rule} <span className="text-quiet">{at(a.openedAt)} to {at(a.resolvedAt)}</span></li>)}</ul></section>}
      </div>; }}</Load>
  </>;
}
