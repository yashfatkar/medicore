import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { NoticeProvider } from '@/components/ui';
import { setToken } from '@/lib/api';
import { SessionProvider } from '@/lib/session';
import type { Role } from '@/lib/types';

type Answer = unknown | ((body: any, url: URL) => unknown);
export const fail = (status: number, code: string, message: string, details?: unknown) => ({ __status: status, error: { code, message, details } });

/** A pretend API. Keys look like "GET /patients". Every call is remembered. */
export function fakeApi(answers: Record<string, Answer>) {
  const calls: { key: string; body: any; headers: Record<string, string>; url: URL }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://test');
    const key = `${init.method ?? 'GET'} ${url.pathname.replace('/api/v1', '')}`;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ key, body, headers: (init.headers ?? {}) as Record<string, string>, url });
    if (!(key in answers)) throw new Error(`Unexpected call: ${key}`);
    const a = answers[key];
    const out = (typeof a === 'function' ? await a(body, url) : a) as { __status?: number } | undefined;
    if (out === undefined) return new Response(null, { status: 204 });
    if ('__lines' in (out as object)) return new Response((out as unknown as { __lines: object[] }).__lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    if (init.signal?.aborted) throw new DOMException('stopped', 'AbortError');
    const { __status = 200, ...json } = out as { __status?: number };
    return new Response(JSON.stringify(json), { status: __status });
  }));
  return { calls, sent: (key: string) => calls.filter((c) => c.key === key) };
}

export const list = (data: unknown[], hasMore = false) => ({ data, page: { page: 1, pageSize: 20, hasMore } });
export const signedIn = (role: Role, extra = {}) => ({
  'POST /auth/refresh': { data: { accessToken: 'token-1' } },
  'GET /auth/me': { data: { email: `${role}@blr.example.test`, hospital: 'Demo', timeZone: 'Asia/Kolkata', roles: [role], staffId: 's1', patientId: role === 'patient' ? 'p1' : null, ...extra } },
});
export function show(ui: ReactNode) {
  setToken(null);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><NoticeProvider><SessionProvider>{ui}</SessionProvider></NoticeProvider></QueryClientProvider>);
}
