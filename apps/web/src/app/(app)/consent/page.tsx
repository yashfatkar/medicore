'use client';
import { Consents } from '@/components/consents';
import { ExchangeList } from '@/components/exchange';
import { PageHead } from '@/components/ui';
import { useMe } from '@/lib/session';
export default function ConsentPage() {
  const id = useMe().patientId!;
  return <>
    <PageHead title="Your consent" sub="You decide how your records are used. A change works at once." />
    <Consents patientId={id} />
    <section className="mt-10"><h2 className="mb-1">Where your records were sent</h2><p className="mb-3 text-quiet">Records that were already sent cannot be taken back.</p><ExchangeList patientId={id} /></section>
  </>;
}
