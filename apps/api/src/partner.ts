// The only place that talks to outside services. The addresses come from settings, never from a request.
export class PartnerError extends Error {
  /** `retry`: trying again later can help. `code` is safe to store and show. */
  constructor(readonly code: string, readonly retry: boolean, readonly waitSeconds?: number) { super(code); }
}
export interface PartnerSettings { url: string; key: string; timeoutMs?: number }
const MAX_ANSWER = 5 * 1024 * 1024;

async function readLimited(res: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MAX_ANSWER) throw new PartnerError('answer_too_large', false);
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

export async function callPartner({ url, key, timeoutMs = 8000 }: PartnerSettings, method: 'GET' | 'POST', path: string,
  { body, idempotencyKey, type = 'application/json' }: { body?: unknown; idempotencyKey?: string; type?: string } = {}): Promise<unknown> {
  let res: Response, text: string;
  try {
    res = await fetch(url.replace(/\/$/, '') + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${key}`, accept: type, ...(body !== undefined && { 'content-type': type }), ...(idempotencyKey && { 'idempotency-key': idempotencyKey }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    text = await readLimited(res);
  } catch (err) {
    if (err instanceof PartnerError) throw err;
    throw new PartnerError((err as Error).name === 'TimeoutError' ? 'too_slow' : 'not_reachable', true);
  }
  if (!res.ok) {
    const after = Number(res.headers.get('retry-after'));
    // 401 and 403 usually mean a wrong setting on our side: keep the work until it is corrected.
    const retry = res.status >= 500 || [401, 403, 408, 425, 429].includes(res.status);
    throw new PartnerError(retry ? `answer_${res.status}` : 'refused', retry, after > 0 ? Math.min(after, 3600) : undefined);
  }
  try { return JSON.parse(text); } catch { throw new PartnerError('answer_not_readable', true); }
}
