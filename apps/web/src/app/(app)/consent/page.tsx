'use client';
import { Consents } from '@/components/consents';
import { PageHead } from '@/components/ui';
import { useMe } from '@/lib/session';
export default function ConsentPage() { return <><PageHead title="Your consent" sub="You decide how your records are used. A change works at once." /><Consents patientId={useMe().patientId!} /></>; }
