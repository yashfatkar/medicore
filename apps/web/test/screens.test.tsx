import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AppLayout from '@/app/(app)/layout';
import StartPage from '@/app/(app)/page';
import MessagesPage from '@/app/(app)/messages/page';
import AssistantPage from '@/app/(app)/assistant/page';
import AiPage from '@/app/(app)/ai/page';
import FileCheckPage from '@/app/(app)/file-check/page';
import ReportsPage from '@/app/(app)/reports/page';
import LoginPage from '@/app/login/page';
import { Consents } from '@/components/consents';
import { Sharing } from '@/components/exchange';
import StatusPage from '@/app/(app)/status/page';
import { Helper } from '@/components/helper';
import { Overview } from '@/components/overview';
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
    ['patient', 'Your appointments', ['Appointments', 'Records', 'Bills', 'Consent', 'Helper', 'Ask MediCore']],
    ['receptionist', 'Today', ['Today', 'Patients', 'Waiting list', 'Ask MediCore']],
    ['doctor', 'Today', ['My day', 'Patients', 'Ask MediCore']],
    ['nurse', 'Today', ['Today', 'Patients', 'Ask MediCore']],
    ['lab_technician', 'Lab orders', ['Lab orders', 'Check a file', 'Ask MediCore']],
    ['billing_officer', 'Patients', ['Patients and bills', 'Ask MediCore']],
    ['administrator', 'Staff', ['Staff', 'Hours and leave', 'Reports', 'Messages', 'Check a file', 'Documents', 'Assistant settings', 'System status', 'Audit log', 'Ask MediCore']],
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

describe('reports', () => {
  const quality = { received: 3, used: 2, excluded: { time_missing: 1 } };
  const sum = { count: 2, median: 12, p90: 20, longest: 21 };
  const good = {
    'GET /reports/utilization': { data: { doctors: [{ name: 'Dr A', availableMinutes: 480, usedMinutes: 240, noShowMinutes: 30, usedPercent: 50 }, { name: 'Dr B', availableMinutes: 0, usedMinutes: 0, noShowMinutes: 0, usedPercent: null }], usedPercent: 50, noShowPercent: 8, dataQuality: quality } },
    'GET /reports/wait-times': { data: { minutes: sum, groups: [{ name: 'Dr A', ...sum }], dataQuality: quality } },
    'GET /reports/lab-turnaround': { data: { hours: null, groups: [], collectionHours: null, waiting: 0, dataQuality: { received: 0, used: 0, excluded: {} } } },
    'GET /reports/population': { data: { total: 20, ages: [{ name: '0 to 17', count: null, hidden: true }, { name: '18 to 34', count: 14, hidden: false }], sexes: [], smallestGroup: 5, dataQuality: { received: 20, used: 20, excluded: {} } } },
  };
  it('show numbers, hidden groups and left-out records', async () => {
    nav.path = '/reports';
    fakeApi({ ...signedIn('administrator'), ...good });
    inside(<ReportsPage />);
    expect(await screen.findByText('No working hours')).toBeVisible();
    expect(await screen.findByText('Fewer than 5, or hidden to protect them')).toBeVisible();
    expect((await screen.findAllByText(/1 record was left out/)).length).toBe(2);
    expect(await screen.findByText('No lab orders in this period.')).toBeVisible();
  });
  it('keep the other reports when one fails', async () => {
    nav.path = '/reports';
    fakeApi({ ...signedIn('administrator'), ...good, 'GET /reports/wait-times': fail(503, 'REPORTS_UNAVAILABLE', 'Reports are not available right now') });
    inside(<ReportsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('not available right now');
    expect(await screen.findByText('No working hours')).toBeVisible();
  });
  it('asks for a sensible period before loading', async () => {
    nav.path = '/reports';
    const fake = fakeApi({ ...signedIn('administrator'), ...good });
    inside(<ReportsPage />);
    await screen.findByText('No working hours');
    const before = fake.calls.length;
    const from = screen.getByLabelText('First day');
    await user.clear(from);
    await user.type(from, '2020-01-01');
    expect(await screen.findByText('Choose at most 92 days')).toBeVisible();
    expect(fake.calls.length).toBe(before);
  });
  it('lists the problems of a file', async () => {
    nav.path = '/file-check';
    const fake = fakeApi({ ...signedIn('lab_technician'), 'POST /reports/file-check/labs': { data: { dataQuality: { received: 2, used: 1, excluded: { missing_value: 1 } }, issues: [{ row: 3, column: 'value', reason: 'missing_value' }], issuesShown: 1, report: {} } } });
    inside(<FileCheckPage />);
    await user.upload(await screen.findByLabelText('CSV file'), new File(['a,b'], 'labs.csv', { type: 'text/csv' }));
    await user.click(screen.getByRole('button', { name: 'Check file' }));
    expect(await screen.findByText('1 of 2 rows can be used')).toBeVisible();
    expect(screen.getByRole('row', { name: '3 value Value is missing' })).toBeVisible();
    expect(fake.sent('POST /reports/file-check/labs')[0]!.headers['content-type']).toBe('text/csv');
  });
});

describe('exchange and messages', () => {
  it('explains what is sent and needs a reason', async () => {
    const fake = fakeApi({ ...signedIn('doctor'), 'GET /patients/p1/exchanges': list([]), 'POST /patients/p1/exchanges': fail(403, 'SHARING_CONSENT_REQUIRED', 'The patient has not agreed to share records with other hospitals') });
    inside(<Sharing patientId="p1" />);
    const open = await screen.findByRole('button', { name: 'Send records' });
    await user.click(open);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/prescriptions and bills are not sent/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Send records' }));
    expect(screen.getByText('Write a reason')).toBeVisible();
    expect(fake.sent('POST /patients/p1/exchanges')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(/Why does/), 'Second opinion{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('has not agreed');
  });
  it('lets a nurse look but not send, and marks outside results as unchecked', async () => {
    fakeApi({ ...signedIn('nurse'), 'GET /patients/p1/exchanges': list([]), 'GET /patients/p1/outside-results': { data: { leftOut: 1, results: [{ id: 'o', name: 'Cholesterol', value: '182 mg/dL', range: null, at: soon, from: 'Partner' }] } } });
    inside(<Sharing patientId="p1" />);
    await user.click(await screen.findByRole('button', { name: 'Look for results elsewhere' }));
    expect(await screen.findByText('Cholesterol: 182 mg/dL')).toBeVisible();
    expect(screen.getByText(/has not checked these results.*1 could not be read safely/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Send records' })).toBeNull();
  });
  it('sends only a failed message again', async () => {
    nav.path = '/messages';
    const m = { id: 'm1', kind: 'booked', channel: 'sms', status: 'failed', attempts: 7, note: 'not_reachable', createdAt: soon, nextAttemptAt: soon };
    const fake = fakeApi({ ...signedIn('administrator'), 'GET /messages': { ...list([m, { ...m, id: 'm2', status: 'delivered', note: null }]), waiting: { count: 0, oldest: null } }, 'POST /messages/m1/retry': { data: {} } });
    inside(<MessagesPage />);
    expect(await screen.findByText('The provider cannot be reached')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Send again' }));
    expect(await screen.findByText('The message will be sent again')).toBeVisible();
    expect(fake.sent('POST /messages/m1/retry')).toHaveLength(1);
  });
});

describe('the assistant', () => {
  const source = { documentId: 'd', title: 'Visiting rules', source: 'Policy P-01', version: 1, heading: 'Times', text: 'From 16:00 to 19:00.' };
  const steps = (...events: object[]) => ({ __lines: events });
  const ask = async (text: string) => { await user.type(await screen.findByLabelText('Your question'), text); await user.click(screen.getByRole('button', { name: 'Ask' })); };
  beforeEach(() => { nav.path = '/assistant'; });
  it('shows the answer as plain text, with its source and feedback', async () => {
    const fake = fakeApi({ ...signedIn('patient'), 'POST /assistant/questions': steps({ type: 'step', step: 'searching' }, { type: 'sources', sources: [source, source] }, { type: 'answer', runId: 'r1', outcome: 'answered', text: 'From 16:00 <img src=x onerror=alert(1)>', sources: [source] }), 'PUT /assistant/runs/r1/feedback': undefined });
    inside(<AssistantPage />);
    await ask('When can visitors come?');
    expect(await screen.findByText('From 16:00 <img src=x onerror=alert(1)>')).toBeVisible();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('Policy P-01, version 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'No' }));
    await user.type(screen.getByLabelText(/What would be correct/), 'Old times');
    await user.click(screen.getByRole('button', { name: 'Send feedback' }));
    expect(await screen.findByText(/Your feedback was saved/)).toBeVisible();
    expect(fake.sent('PUT /assistant/runs/r1/feedback')[0]!.body).toEqual({ helpful: false, comment: 'Old times' });
  });
  it('sends an emergency to 112 and gives no other answer', async () => {
    fakeApi({ ...signedIn('patient'), 'POST /assistant/questions': steps({ type: 'answer', runId: 'r', outcome: 'refused', reason: 'emergency', text: '', sources: [] }) });
    inside(<AssistantPage />);
    await ask('I have chest pain');
    expect(await screen.findByRole('alert')).toHaveTextContent('112');
  });
  it('can be stopped, and explains when it is switched off', async () => {
    let free = () => {};
    let off = false;
    fakeApi({ ...signedIn('patient'), 'POST /assistant/questions': () => (off ? fail(503, 'ASSISTANT_OFF', 'The assistant is switched off. Everything else works as usual') : new Promise((r) => { free = () => r(steps({ type: 'answer', runId: 'r', outcome: 'answered', text: 'too late', sources: [] })); })) });
    inside(<AssistantPage />);
    await ask('When can visitors come?');
    await user.click(await screen.findByRole('button', { name: 'Stop' }));
    free();
    expect(await screen.findByText('Stopped without an answer.')).toBeVisible();
    expect(screen.queryByText('too late')).toBeNull();
    off = true;
    await ask('And now?');
    expect(await screen.findByRole('alert')).toHaveTextContent('switched off');
  });
  it('says so when the answer breaks off before the end', async () => {
    fakeApi({ ...signedIn('patient'), 'POST /assistant/questions': steps({ type: 'step', step: 'searching' }) });
    inside(<AssistantPage />);
    await ask('When can visitors come?');
    expect(await screen.findByRole('alert')).toHaveTextContent('The answer stopped. Try again.');
  });
  it('shows the facts behind each sentence of the overview, and the facts alone without a model', async () => {
    let outcome = 'answered';
    fakeApi({ ...signedIn('doctor'), 'POST /patients/p1/overview': () => steps({ type: 'facts', facts: ['Visit on 1 Dec', 'Lab 92'] }, { type: 'overview', runId: 'r', outcome, sentences: outcome === 'answered' ? [{ text: 'One visit.', facts: [1] }] : [], leftOut: 1 }) });
    nav.path = '/';
    inside(<Overview patientId="p1" />);
    await user.click(await screen.findByRole('button', { name: 'Prepare overview' }));
    expect(await screen.findByText('(fact 1)')).toBeVisible();
    expect(screen.getByText(/1 sentence was removed/)).toBeVisible();
    outcome = 'sources_only';
    await user.click(screen.getByRole('button', { name: 'Prepare again' }));
    expect(await screen.findByText(/No safe overview could be written/)).toBeVisible();
    expect(screen.getByText('Lab 92')).toBeVisible();
  });
  it('warns the administrator and asks before switching off', async () => {
    nav.path = '/ai';
    const zero = { total: 0, answered: 0, notFound: 0, refused: 0, sourcesOnly: 0, failed: 0, cancelled: 0, medianMs: null, p90Ms: null, helpful: 0, notHelpful: 0 };
    const fake = fakeApi({ ...signedIn('administrator'), 'PATCH /ai/settings': { data: {} }, 'GET /ai/status': { data: { settings: { enabled: true, answerPrompt: null, summaryPrompt: null, agentPrompt: null, agentEnabled: true, dailyTokens: 1000, usedToday: 900 }, service: null, stats: zero, helper: { total: 0, approved: 0, undone: 0, dropped: 0, notPossible: 0, fromMcp: 0 }, comments: [], documentsWaiting: 0 } } });
    inside(<AiPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/does not answer.*90% of today/);
    await user.click(screen.getByRole('button', { name: 'Switch off' }));
    expect(fake.sent('PATCH /ai/settings')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, switch off' }));
    await waitFor(() => expect(fake.sent('PATCH /ai/settings')[0]!.body).toEqual({ enabled: false }));
  });
});

describe('the appointment helper', () => {
  const run = (status: string, more = {}) => ({ id: 'r1', source: 'web', status, reason: null, revision: 1, proposal: null, messages: ['Move it'], expiresAt: soon, undoUntil: null, steps: [{ kind: 'tool', name: 'find_free_times', outcome: 'ok' }], choices: [], ...more });
  const move = { tool: 'move_appointment', canUndo: true, doctorName: 'Dr Demo', startsAt: soon, oldStartsAt: soon };
  const steps = (...events: object[]) => ({ __lines: events });
  const none = { ...signedIn('patient'), 'GET /agent/runs/latest': { data: null } };
  const ask = async (text: string) => { await user.type(await screen.findByLabelText('What do you need?'), text); await user.click(screen.getByRole('button', { name: 'Send' })); };
  beforeEach(() => { nav.path = '/helper'; });
  it('changes something only after the click of a person, and sends which proposal was seen', async () => {
    const fake = fakeApi({ ...none, 'POST /agent/runs': steps({ type: 'started', id: 'r1' }, { type: 'step', tool: 'list_appointments', ok: true }, { type: 'run', run: run('waiting_approval', { proposal: move, revision: 3 }) }),
      'POST /agent/runs/r1/approve': { data: run('done', { proposal: move, undoUntil: soon, messages: [] }) }, 'POST /agent/runs/r1/undo': { data: run('undone', { proposal: move }) } });
    inside(<Helper />);
    await ask('Move it');
    expect(await screen.findByRole('region', { name: 'Proposal' })).toHaveTextContent(/Move the appointment\?.*Dr Demo/);
    expect(fake.sent('POST /agent/runs/r1/approve')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, move it' }));
    expect(await screen.findByText('Appointment moved')).toBeVisible();
    expect(fake.sent('POST /agent/runs/r1/approve')[0]!.body).toEqual({ revision: 3 });
    await user.click(screen.getByRole('button', { name: /^Undo/ }));
    await user.click(screen.getByRole('button', { name: 'Yes, undo' }));
    expect(await screen.findByText('The change was undone.')).toBeVisible();
  });
  it('offers choices, and says plainly when something cannot be undone', async () => {
    const fake = fakeApi({ ...none, 'POST /agent/runs': steps({ type: 'run', run: run('needs_input', { reason: 'which_appointment', choices: [{ ref: 'A2', doctor: 'Dr Demo', department: null, startsAt: soon }] }) }),
      'POST /agent/runs/r1/continue': steps({ type: 'run', run: run('waiting_approval', { proposal: { tool: 'cancel_appointment', canUndo: false, doctorName: 'Dr Demo', startsAt: soon } }) }) });
    inside(<Helper />);
    await ask('Cancel it');
    await user.click(await screen.findByRole('button', { name: /^Dr Demo/ }));
    expect(await screen.findByText('This cannot be undone.')).toBeVisible();
    expect(fake.sent('POST /agent/runs/r1/continue')[0]!.body).toEqual({ text: 'A2' });
    expect(screen.queryByRole('button', { name: 'Another time' })).toBeNull();
  });
  it('goes on after a stop, for reception too', async () => {
    const fake = fakeApi({ ...signedIn('receptionist'), 'GET /agent/runs/latest': { data: run('working', { reason: 'model_unavailable' }) }, 'POST /agent/runs/r1/continue': steps({ type: 'run', run: run('waiting_approval', { proposal: move }) }) });
    nav.path = '/';
    inside(<Helper patientId="p1" />);
    await user.click(await screen.findByRole('button', { name: 'Go on' }));
    expect(await screen.findByRole('button', { name: 'Yes, move it' })).toBeVisible();
    expect(fake.sent('POST /agent/runs/r1/continue')[0]!.body).toEqual({});
  });
  it('warns about a proposal of another program, and sends an emergency to 112', async () => {
    fakeApi({ ...signedIn('patient'), 'GET /agent/runs/latest': { data: run('waiting_approval', { source: 'mcp', proposal: move, messages: [] }) } });
    const first = inside(<Helper />);
    expect(await screen.findByText(/Approve it only if you asked for it/)).toBeVisible();
    first.unmount();
    fakeApi({ ...none, 'POST /agent/runs': steps({ type: 'run', run: run('refused', { reason: 'emergency' }) }) });
    inside(<Helper />);
    await ask('chest pain');
    expect(await screen.findByRole('alert')).toHaveTextContent('112');
  });
});

describe('system status', () => {
  it('says what is wrong, what the system did, and what to do', async () => {
    nav.path = '/status';
    fakeApi({ ...signedIn('administrator'), 'GET /ops/status': { data: {
      alerts: [{ id: 'a1', rule: 'agent_runaway', level: 'critical', value: 3, threshold: 3, action: 'helper_switched_off', openedAt: soon, resolvedAt: null, wholeSystem: false, person: null }],
      requests: [], queues: [{ name: 'messages', waiting: 2, oldest: soon }], ai: { uses: 0, fallbacks: 0, failed: 0, foundNothing: 0, medianMs: null, p90Ms: null, tokens: 0 }, tools: [], backups: { lastBackup: null, lastRestoreCheck: null } } } });
    inside(<StatusPage />);
    expect(await screen.findByRole('heading', { name: 'Urgent: The appointment helper runs in circles' })).toBeVisible();
    expect(screen.getByText(/switched the helper off by itself/)).toBeVisible();
    expect(screen.getByText(/Go back to an older prompt/)).toBeVisible();
    expect(screen.getAllByText('Never')).toHaveLength(2);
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
