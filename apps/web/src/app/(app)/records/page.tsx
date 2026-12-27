'use client';
import { ClinicalRecord } from '@/components/records';
import { PageHead } from '@/components/ui';
import { useMe } from '@/lib/session';
export default function RecordsPage() { return <><PageHead title="Your records" /><ClinicalRecord patientId={useMe().patientId!} /></>; }
