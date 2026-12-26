'use client';
import { useState } from 'react';
import { Offer, Waiting } from '@/components/patient-home';
import { Load, PageHead, Pager } from '@/components/ui';
import { useApi } from '@/lib/data';
import type { Page, WaitlistEntry } from '@/lib/types';

export default function WaitlistPage() {
  const [page, setPage] = useState(1);
  const offers = useApi<Page<WaitlistEntry>>('/waitlist?status=offered&pageSize=100');
  const waiting = useApi<Page<WaitlistEntry>>(`/waitlist?status=waiting&page=${page}`);
  return <>
    <PageHead title="Waiting list" sub="When an appointment is cancelled, the first suitable patient is offered the time." />
    {offers.data?.data.map((w) => <Offer key={w.id} entry={w} forStaff />)}
    <Load from={waiting}>{(l) => <><Waiting items={l.data} forStaff empty="Nobody is waiting." /><Pager page={page} info={l.page} onChange={setPage} /></>}</Load>
  </>;
}
