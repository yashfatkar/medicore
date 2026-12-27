export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string,
    readonly details?: unknown, readonly requestId?: string) { super(message); }
}

// Kept in memory only: other scripts and later visitors cannot read it from storage.
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSignedOut = () => {};
export const setToken = (t: string | null) => { accessToken = t; };
export const whenSignedOut = (fn: () => void) => { onSignedOut = fn; };

async function askForToken(): Promise<boolean> {
  const res = await fetch('/api/v1/auth/refresh', { method: 'POST' });
  if (res.status === 401) { accessToken = null; return false; }
  if (!res.ok) throw new ApiError(res.status, 'UNAVAILABLE', 'MediCore is not available right now. Try again in a moment.');
  accessToken = (await res.json()).data.accessToken;
  return true;
}
/** Each refresh token works once, so only one refresh may run at a time, across all tabs. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (navigator.locks ? navigator.locks.request('medicore-refresh', askForToken) : askForToken())
    .finally(() => { refreshing = null; });
  return refreshing;
}

interface Options { method?: string; body?: unknown; idempotencyKey?: string; signal?: AbortSignal }
async function request(path: string, { method = 'GET', body, idempotencyKey, signal }: Options): Promise<Response> {
  const send = (token: string | null) => fetch(`/api/v1${path}`, {
    method, signal,
    headers: {
      ...(token && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': body instanceof Blob ? 'text/csv' : 'application/json' }),
      ...(idempotencyKey && { 'idempotency-key': idempotencyKey }),
    },
    body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
  });
  let res: Response;
  try {
    const used = accessToken;
    res = await send(used);
    if (res.status === 401 && path !== '/auth/login') {
      // Another request may already have fetched a new token.
      if (accessToken !== used || await refreshSession()) res = await send(accessToken);
      if (res.status === 401) onSignedOut();
    }
  } catch (err) {
    if (err instanceof ApiError || signal?.aborted) throw err;
    throw lost();
  }
  if (!res.ok) {
    const e = (await res.json().catch(() => null))?.error;
    throw new ApiError(res.status, e?.code ?? 'UNAVAILABLE', e?.message ?? 'MediCore is not available right now. Try again in a moment.', e?.details, e?.requestId);
  }
  return res;
}
const lost = () => new ApiError(0, 'NETWORK', 'MediCore cannot be reached. Check your connection and try again.');

export async function api<T = unknown>(path: string, options: Options = {}): Promise<T> {
  const res = await request(path, options);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** For answers that arrive in steps: one JSON object for each line. */
export async function apiStream<E extends { type: string }>(path: string, body: unknown, signal: AbortSignal, onEvent: (event: E) => void) {
  const res = await request(path, { method: 'POST', body, signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '', last = '';
  for (;;) {
    let part;
    try { part = await reader.read(); } catch (err) { if (signal.aborted) throw err; throw lost(); }
    rest += part.value ?? '';
    const lines = rest.split('\n');
    rest = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line);
      last = event.type;
      if (event.type === 'error') throw new ApiError(500, 'STREAM', event.message, undefined, event.requestId);
      onEvent(event);
    }
    if (part.done) return last;
  }
}

/** Same content, same key: pressing the button again after a lost answer does nothing twice. */
export function idempotencyKeys() {
  let last = { content: '', key: '' };
  return (body: unknown) => {
    const content = JSON.stringify(body);
    if (last.content !== content) last = { content, key: crypto.randomUUID() };
    return last.key;
  };
}
