import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AppLayout from '@/app/(app)/layout';
import StartPage from '@/app/(app)/page';
import LoginPage from '@/app/login/page';
import { Consents } from '@/components/consents';
import { Invoices } from '@/components/invoices';
import { ClinicalRecord } from '@/components/records';
import type { Role } from '@/lib/types';
import { fail, fakeApi, list, show, signedIn } from './helpers';

const nav = vi.hoisted(() => ({ path: '/', replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.path, useRouter: () => nav, useParams: () => ({ id: 'p1' }) }));
beforeEach(() => { nav.path = '/'; nav.replace.mockClear(); nav.push.mockClear(); });

const soon = new Date(Date.now() + 86_400_000).toISOString();
const appointment = (status: string, more = {}) => ({ id: 'a1', patientId: 'p1', patientName: 'Test One', providerId: 'd1', providerName: 'Dr Demo', startsAt: soon, endsAt: new Date(Date.parse(soon) + 1_800_000).toISOString(), status, reason: null, ...more });
const inside = (ui = <StartPage />) => show(<AppLayout>{ui}</AppLayout>);
const user = userEvent.setup();

describe('login', () => {
  const out = { 'POST /auth/refresh': fail(401, 'UNAUTHENTICATED', 'x') };
  it('checks the form before sending anything', async () => {
    const fake = fakeApi(out);
    show(<LoginPage />);
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByText('Enter your full email address')).toBeVisible();
    expect(screen.getByLabelText('Email')).toBeInvalid();
    expect(fake.sent('POST /auth/login')).toHaveLength(0);
  });
  it('shows the reason when login is refused, and keeps the email', async () => {
    fakeApi({ ...out, 'POST /auth/login': fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect') });
    show(<LoginPage />);
    await user.type(screen.getByLabelText('Email'), 'a@b.test');
    await user.type(screen.getByLabelText('Password'), 'wrong{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect');
    expect(screen.getByLabelText('Email')).toHaveValue('a@b.test');
  });
  it('sends a visitor without a session to the login page', async () => {
    fakeApi(out);
    inside();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/login'));
  });
  it('offers another try when the service is down, and does not log out', async () => {
    fakeApi({ 'POST /auth/refresh': fail(503, 'X', 'x') });
    inside();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe('each role sees its own start page and menu', () => {
  const empty = { 'GET /appointments': list([]), 'GET /waitlist': list([]), 'GET /providers': list([]), 'GET /lab-orders': list([]), 'GET /patients': list([]), 'GET /staff': list([]) };
  it.each<[Role, string, string[]]>([
    ['patient', 'Your appointments', ['Appointments', 'Records', 'Bills', 'Consent']],
    ['receptionist', 'Today', ['Today', 'Patients', 'Waiting list']],
    ['doctor', 'Today', ['My day', 'Patients']],
    ['nurse', 'Today', ['Today', 'Patients']],
    ['lab_technician', 'Lab orders', ['Lab orders']],
    ['billing_officer', 'Patients', ['Patients and bills']],
    ['administrator', 'Staff', ['Staff', 'Hours and leave', 'Audit log']],
  ])('%s', async (role, heading, links) => {
    fakeApi({ ...signedIn(role), ...empty });
    inside();
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeVisible();
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('link').map((l) => l.textContent)).toEqual(links);
  });
  it('does not open a page of another role', async () => {
    nav.path = '/audit';
    const fake = fakeApi(signedIn('doctor'));
    inside(<p>secret page</p>);
    expect(await screen.findByText('This page is not for your role')).toBeVisible();
    expect(screen.queryByText('secret page')).toBeNull();
    expect(fake.sent('GET /audit-logs')).toHaveLength(0);
  });
});

describe('appointments', () => {
  const base = (role: Role, a: object) => ({ ...signedIn(role), 'GET /appointments': list([a]), 'GET /waitlist': list([]), 'GET /providers': list([]) });
  it('gives reception the actions that fit the status', async () => {
    fakeApi(base('receptionist', appointment('booked')));
    inside();
    expect(await screen.findByRole('button', { name: 'Check in' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Did not come' })).toBeNull(); // has not started
  });
  it('never lets a patient check in', async () => {
    fakeApi(base('patient', appointment('booked')));
    inside();
    expect(await screen.findByRole('button', { name: 'Move' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull();
  });
  it('asks before cancelling and explains a refusal', async () => {
    const fake = fakeApi({ ...base('patient', appointment('booked')), 'POST /appointments/a1/status': fail(409, 'INVALID_TRANSITION', 'Cannot change from completed to cancelled') });
    inside();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(fake.sent('POST /appointments/a1/status')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, cancel it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot change from completed to cancelled');
  });
  it('shows a taken slot and reuses the key when the same booking is sent again', async () => {
    let tries = 0;
    const slot = { startsAt: soon, endsAt: soon, localStart: '2027-01-04 10:00' };
    const fake = fakeApi({ ...base('patient', appointment('completed')), 'GET /providers': list([{ id: 'd1', fullName: 'Dr Demo', department: null }]),
      'GET /providers/d1/availability': { data: { timeZone: 'Asia/Kolkata', slots: [slot] } },
      'POST /appointments': () => (++tries === 1 ? fail(503, 'X', 'Not available') : { __status: 201, data: {} }) });
    inside();
    await user.click(await screen.findByRole('button', { name: 'Book an appointment' }));
    await user.selectOptions(await screen.findByLabelText('Doctor'), 'd1');
    await user.click(await screen.findByRole('button', { name: '10:00' }));
    await user.click(screen.getByRole('button', { name: /^Book .+ at/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not available');
    await user.click(screen.getByRole('button', { name: /^Book .+ at/ }));
    expect(await screen.findByText('Appointment booked')).toBeVisible();
    const [a, b] = fake.sent('POST /appointments').map((c) => c.headers['idempotency-key']);
    expect(a).toBeTruthy();
    expect(a).toBe(b);
  });
});

describe('sensitive records', () => {
  it('explains missing consent once and asks for nothing more', async () => {
    const fake = fakeApi({ ...signedIn('doctor'), 'GET /patients/p1/encounters': fail(403, 'CONSENT_REQUIRED', 'x') });
    inside(<ClinicalRecord patientId="p1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('has not given treatment consent');
    expect(fake.sent('GET /patients/p1/prescriptions')).toHaveLength(0);
  });
  it('asks before withdrawing consent', async () => {
    const fake = fakeApi({ ...signedIn('patient'), 'DELETE /patients/p1/consents/treatment': undefined,
      'GET /patients/p1/consents': { data: [{ id: 'c', scope: 'treatment', grantedAt: soon, expiresAt: null, revokedAt: null, active: true }] } });
    inside(<Consents patientId="p1" />);
    await user.click(await screen.findByRole('button', { name: 'Withdraw' }));
    expect(fake.sent('DELETE /patients/p1/consents/treatment')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, withdraw' }));
    expect(await screen.findByText('Consent withdrawn')).toBeVisible();
  });
  it('makes the lab type the number from the sample and never shows it', async () => {
    const order = { id: 'o1', patientId: 'p1', patientName: 'Test One', testCode: 'G', testName: 'Glucose', status: 'collected', orderedAt: soon, results: [] };
    const fake = fakeApi({ ...signedIn('lab_technician'), 'GET /lab-orders': list([order]), 'POST /lab-orders/o1/results': fail(422, 'PATIENT_MISMATCH', 'The patient number on the sample does not match this order') });
    inside();
    await user.click(await screen.findByRole('button', { name: 'Enter result' }));
    await user.click(screen.getByRole('button', { name: 'Save result' }));
    expect(screen.getByText('Type the number from the sample label')).toBeVisible();
    await user.type(screen.getByLabelText('Patient number on the sample'), 'BLR-0002');
    await user.type(screen.getByLabelText('Result'), '5.2');
    await user.type(screen.getByLabelText('Unit'), 'mg/dL');
    await user.click(screen.getByRole('button', { name: 'Save result' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('does not match');
    expect(fake.sent('POST /lab-orders/o1/results')[0]!.body).toEqual({ labelMrn: 'BLR-0002', valueNumeric: 5.2, unit: 'mg/dL' });
  });
  it('gives a patient no billing buttons', async () => {
    fakeApi({ ...signedIn('patient'), 'GET /patients/p1/invoices': list([{ id: 'i', number: 'INV-1', status: 'issued', issuedAt: soon, createdAt: soon, totalPaise: 50000, paidPaise: 0, lines: [] }]) });
    inside(<Invoices patientId="p1" />);
    expect(await screen.findByText(/Still to pay: ₹500.00/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /bill|payment/i })).toBeNull();
  });
  it('clears everything at logout', async () => {
    fakeApi({ ...signedIn('patient'), 'GET /appointments': list([appointment('booked')]), 'GET /waitlist': list([]), 'POST /auth/logout': undefined });
    inside();
    expect(await screen.findByText('Dr Demo')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/login'));
    expect(screen.queryByText('Dr Demo')).toBeNull();
  });
});
