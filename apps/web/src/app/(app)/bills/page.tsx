'use client';
import { Invoices } from '@/components/invoices';
import { PageHead } from '@/components/ui';
import { useMe } from '@/lib/session';
export default function BillsPage() { return <><PageHead title="Your bills" /><Invoices patientId={useMe().patientId!} /></>; }
