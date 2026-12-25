export type Role = 'patient' | 'receptionist' | 'doctor' | 'nurse' | 'lab_technician' | 'billing_officer' | 'administrator';
export interface Me { email: string; hospital: string; timeZone: string; roles: Role[]; staffId: string | null; patientId: string | null }
export interface Page<T> { data: T[]; page: { page: number; pageSize: number; hasMore: boolean } }
export interface One<T> { data: T }

export interface Patient { id: string; mrn: string; fullName: string; dateOfBirth: string; sex: string; phone: string | null }
export type AppointmentStatus = 'held' | 'booked' | 'checked_in' | 'in_progress' | 'completed' | 'cancelled' | 'no_show';
export interface Appointment {
  id: string; patientId: string; patientName: string; providerId: string; providerName: string;
  startsAt: string; endsAt: string; status: AppointmentStatus; reason: string | null;
}
export interface Provider { id: string; fullName: string; department: string | null }
export interface Slot { startsAt: string; endsAt: string; localStart: string }
export interface WaitlistEntry {
  id: string; patientId: string; patientName: string; providerId: string; providerName: string; fromDate: string; toDate: string;
  status: 'waiting' | 'offered' | 'booked' | 'cancelled'; offerExpiresAt: string | null; startsAt: string | null;
}
export interface Encounter {
  id: string; patientId: string; providerId: string; providerName: string; appointmentId: string;
  status: 'open' | 'completed' | 'cancelled'; notes: string | null; startedAt: string; endedAt: string | null;
  diagnoses?: { id: string; code: string; description: string; isPrimary: boolean }[];
}
export interface PrescriptionItem { medication: string; dose: string; frequency: string; durationDays: number }
export interface Prescription { id: string; encounterId: string; status: string; createdAt: string; prescribedBy: string; items: PrescriptionItem[] }
export interface LabResult {
  id: string; valueNumeric: number | null; valueText: string | null; unit: string | null;
  referenceLow: number | null; referenceHigh: number | null; correctsId: string | null; resultedAt: string;
}
export interface LabOrder {
  id: string; patientId: string; patientName: string; encounterId: string; testCode: string; testName: string;
  status: 'ordered' | 'collected' | 'resulted' | 'cancelled'; orderedAt: string; results: LabResult[];
}
export interface Invoice {
  id: string; number: string; status: 'draft' | 'issued' | 'paid' | 'void'; issuedAt: string | null; createdAt: string;
  totalPaise: number; paidPaise: number; lines: { description: string; quantity: number; unitPricePaise: number; totalPaise: number }[];
}
export type ConsentScope = 'treatment' | 'data_sharing' | 'notifications' | 'ai_assistance';
export interface Consent { id: string; scope: ConsentScope; grantedAt: string; expiresAt: string | null; revokedAt: string | null; active: boolean }
export interface Staff { id: string; fullName: string; email: string; isActive: boolean; department: string | null; roles: Role[] }
export interface AuditEntry { id: number; createdAt: string; actor: string | null; action: string; outcome: string; reason: string | null; patientId: string | null; requestId: string | null }
