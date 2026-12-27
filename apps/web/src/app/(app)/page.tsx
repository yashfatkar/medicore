'use client';
import { DayBoard } from '@/components/day-board';
import { LabQueue } from '@/components/lab-queue';
import { PatientHome } from '@/components/patient-home';
import { PatientList } from '@/components/patient-list';
import { StaffList } from '@/components/staff-list';
import { useMe } from '@/lib/session';

export default function StartPage() {
  switch (useMe().role) {
    case 'patient': return <PatientHome />;
    case 'lab_technician': return <LabQueue />;
    case 'billing_officer': return <PatientList />;
    case 'administrator': return <StaffList />;
    default: return <DayBoard />;
  }
}
