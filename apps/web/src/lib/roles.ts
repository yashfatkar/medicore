import type { Role } from './types';

const ASK = { href: '/assistant', label: 'Ask MediCore' };

/** Each role follows its own colour, like the lines painted on a hospital floor. */
export const ROLES: Record<Role, { label: string; color: string; nav: { href: string; label: string }[] }> = {
  patient: { label: 'Patient', color: '#1f5fa8', nav: [
    { href: '/', label: 'Appointments' }, { href: '/records', label: 'Records' }, { href: '/bills', label: 'Bills' }, { href: '/consent', label: 'Consent' }, { href: '/helper', label: 'Helper' }, ASK] },
  receptionist: { label: 'Reception', color: '#ad4a0c', nav: [
    { href: '/', label: 'Today' }, { href: '/patients', label: 'Patients' }, { href: '/waitlist', label: 'Waiting list' }, ASK] },
  doctor: { label: 'Doctor', color: '#0a6e55', nav: [{ href: '/', label: 'My day' }, { href: '/patients', label: 'Patients' }, ASK] },
  nurse: { label: 'Nurse', color: '#6d3f96', nav: [{ href: '/', label: 'Today' }, { href: '/patients', label: 'Patients' }, ASK] },
  lab_technician: { label: 'Laboratory', color: '#a32c62', nav: [{ href: '/', label: 'Lab orders' }, { href: '/file-check', label: 'Check a file' }, ASK] },
  billing_officer: { label: 'Billing', color: '#7a5c00', nav: [{ href: '/', label: 'Patients and bills' }, ASK] },
  administrator: { label: 'Administration', color: '#46536b', nav: [
    { href: '/', label: 'Staff' }, { href: '/doctors', label: 'Hours and leave' }, { href: '/reports', label: 'Reports' }, { href: '/messages', label: 'Messages' }, { href: '/file-check', label: 'Check a file' }, { href: '/documents', label: 'Documents' }, { href: '/ai', label: 'Assistant settings' }, { href: '/status', label: 'System status' }, { href: '/audit', label: 'Audit log' }, ASK] },
};
/** Which roles may open which page. The API checks again; this only avoids dead ends. */
export const PAGE_ROLES: { path: RegExp; roles: Role[] }[] = [
  { path: /^\/patients$/, roles: ['receptionist', 'doctor', 'nurse'] },
  { path: /^\/patients\/[^/]+$/, roles: ['receptionist', 'doctor', 'nurse', 'billing_officer'] },
  { path: /^\/visits\/[^/]+$/, roles: ['doctor', 'nurse', 'patient'] },
  { path: /^\/(records|bills|consent|helper)$/, roles: ['patient'] },
  { path: /^\/waitlist$/, roles: ['receptionist'] },
  { path: /^\/(doctors|audit|reports|messages|documents|ai|status)$/, roles: ['administrator'] },
  { path: /^\/file-check$/, roles: ['administrator', 'lab_technician'] },
];
export const mayOpen = (path: string, role: Role) => path === '/' || path === '/assistant' || PAGE_ROLES.some((p) => p.path.test(path) && p.roles.includes(role));
