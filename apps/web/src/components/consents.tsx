'use client';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { day } from '@/lib/format';
import { useMe } from '@/lib/session';
import type { Consent, ConsentScope, One } from '@/lib/types';
import { Button, ConfirmButton, Load, Problem, useNotice } from './ui';

const SCOPES: { scope: ConsentScope; title: string; given: string; without: string }[] = [
  { scope: 'treatment', title: 'Treatment', given: 'Doctors, nurses and the lab giving care can open visits, prescriptions and lab work.', without: 'Doctors, nurses and the lab cannot open visits, prescriptions or lab work, even during a visit.' },
  { scope: 'data_sharing', title: 'Sharing with other hospitals', given: 'The doctor may send records to another hospital and ask it for results.', without: 'Records are not sent to other hospitals, and doctors cannot ask them for results.' },
  { scope: 'notifications', title: 'Messages', given: 'MediCore sends emails and SMS about appointments.', without: 'MediCore sends no messages.' },
  { scope: 'ai_assistance', title: 'AI assistance', given: 'The assistant may prepare a short overview of the records for the doctor or nurse giving care.', without: 'The assistant cannot use the records.' },
];

export function Consents({ patientId }: { patientId: string }) {
  const { timeZone } = useMe();
  const notice = useNotice();
  const list = useApi<One<Consent[]>>(`/patients/${patientId}/consents`);
  const change = useAction(({ scope, give }: { scope: ConsentScope; give: boolean }) =>
    api(`/patients/${patientId}/consents/${scope}`, give ? { method: 'PUT', body: {} } : { method: 'DELETE' }),
  (_r, v) => notice(v.give ? 'Consent given' : 'Consent withdrawn'));
  return (
    <Load from={list}>{({ data }) => (
      <div>
        <Problem error={change.error} />
        <ul className="border-t border-rule">{SCOPES.map(({ scope, title, given, without }) => {
          const active = data.find((c) => c.scope === scope && c.active);
          return (
            <li key={scope} className="grid gap-3 border-b border-rule py-4 sm:grid-cols-[1fr_auto]">
              <div>
                <h3>{title}: {active ? 'given' : 'not given'}</h3>
                <p>{active ? given : without}</p>
                {active && <p className="text-sm text-quiet">Since {day(active.grantedAt, timeZone)}{active.expiresAt && `, until ${day(active.expiresAt, timeZone)}`}</p>}
              </div>
              {active
                ? <ConfirmButton question={`Withdraw consent for ${title.toLowerCase()}?`} confirm="Yes, withdraw" busy={change.isPending} onConfirm={() => change.mutate({ scope, give: false })}>Withdraw</ConfirmButton>
                : <Button busy={change.isPending} onClick={() => change.mutate({ scope, give: true })} aria-label={`Give consent for ${title.toLowerCase()}`}>Give consent</Button>}
            </li>
          );
        })}</ul>
      </div>
    )}</Load>
  );
}
