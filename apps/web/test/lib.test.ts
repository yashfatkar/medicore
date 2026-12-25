import { describe, expect, it } from 'vitest';
import { api, ApiError, idempotencyKeys, setToken, whenSignedOut } from '@/lib/api';
import { addDays, age, clock, toInstant, todayIn, toPaise } from '@/lib/format';
import { mayOpen, ROLES } from '@/lib/roles';
import type { Role } from '@/lib/types';
import { fail, fakeApi } from './helpers';

describe('dates and money', () => {
  it('uses the hospital clock', () => {
    expect(clock('2027-01-04T04:30:00Z', 'Asia/Kolkata')).toBe('10:00');
    expect(todayIn('Asia/Kolkata', new Date('2027-01-04T19:00:00Z'))).toBe('2027-01-05');
    expect(toInstant('2027-01-04', '09:00', 'Asia/Kolkata')).toBe('2027-01-04T03:30:00.000Z');
  });
  it('handles clock changes', () => {
    expect(toInstant('2027-03-13', '09:00', 'America/New_York')).toBe('2027-03-13T14:00:00.000Z');
    expect(toInstant('2027-03-14', '09:00', 'America/New_York')).toBe('2027-03-14T13:00:00.000Z');
    expect(toInstant('2027-03-14', '00:00', 'America/New_York')).toBe('2027-03-14T05:00:00.000Z');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
  });
  it('counts a birthday correctly', () => {
    expect(age('1990-12-26', '2026-12-25')).toBe(35);
    expect(age('1990-12-25', '2026-12-25')).toBe(36);
  });
  it('turns rupees into paise without rounding errors', () => {
    expect([toPaise('1,250.50'), toPaise('19.9'), toPaise('0.07'), toPaise('500')]).toEqual([125050, 1990, 7, 50000]);
    for (const bad of ['', '-5', '1.234', 'abc', '1e3']) expect(toPaise(bad)).toBeNull();
  });
});

describe('API client', () => {
  it('refreshes once for many calls, then repeats them', async () => {
    let valid = 'new';
    const fake = fakeApi({
      'POST /auth/refresh': async () => { await new Promise((r) => setTimeout(r, 10)); return { data: { accessToken: 'new' } }; },
      'GET /a': () => (fake.calls.at(-1)!.headers.authorization === `Bearer ${valid}` ? { data: 'ok' } : fail(401, 'UNAUTHENTICATED', 'Please log in')),
    });
    setToken('old');
    const all = await Promise.all([1, 2, 3].map(() => api('/a')));
    expect(all).toEqual(Array(3).fill({ data: 'ok' }));
    expect(fake.sent('POST /auth/refresh')).toHaveLength(1);
  });
  it('reports a finished session', async () => {
    fakeApi({ 'POST /auth/refresh': fail(401, 'UNAUTHENTICATED', 'x'), 'GET /a': fail(401, 'UNAUTHENTICATED', 'Please log in') });
    let out = 0;
    whenSignedOut(() => out++);
    await expect(api('/a')).rejects.toMatchObject({ status: 401 });
    expect(out).toBe(1);
  });
  it('explains a lost connection', async () => {
    fakeApi({ 'GET /a': () => { throw new TypeError('fetch failed'); } });
    await expect(api('/a')).rejects.toEqual(expect.objectContaining({ code: 'NETWORK' } satisfies Partial<ApiError>));
  });
  it('keeps the idempotency key for a repeat and changes it for new content', () => {
    const key = idempotencyKeys();
    const first = key({ a: 1 });
    expect(key({ a: 1 })).toBe(first);
    expect(key({ a: 2 })).not.toBe(first);
  });
});

describe('pages for each role', () => {
  it('opens every page in the menu of each role', () => {
    for (const [role, { nav }] of Object.entries(ROLES)) for (const n of nav) expect(mayOpen(n.href, role as Role), `${role} ${n.href}`).toBe(true);
  });
  it('keeps staff pages and patient pages apart', () => {
    expect(mayOpen('/audit', 'doctor')).toBe(false);
    expect(mayOpen('/patients', 'patient')).toBe(false);
    expect(mayOpen('/patients/x', 'administrator')).toBe(false);
    expect(mayOpen('/visits/x', 'receptionist')).toBe(false);
    expect(mayOpen('/bills', 'billing_officer')).toBe(false);
  });
});
