// The clients of other services, against a small real server that misbehaves on purpose.
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { createAi, shapes } from '../src/ai/client.js';
import { createAnalytics } from '../src/analytics.js';
import { memoryLimiter, redisLimiter } from '../src/rate-limit.js';

const logger = pino({ level: 'silent' }), key = 'k'.repeat(32), o = { requestId: 'request-1' };
let server: Server | undefined;
afterEach(() => { server?.closeAllConnections(); server?.close(); server = undefined; });
async function serve(answer: RequestListener) {
  server = createServer(answer);
  await new Promise<void>((r) => { server!.listen(0, r); });
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}
const json = (status: number, body: unknown): RequestListener => (_req, res) => { res.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body)); };
const good = { embedModel: 'm', vectors: [[1, 0]] };

describe('AI client', () => {
  const embed = (ai: ReturnType<typeof createAi>, more = {}) => ai.call('/v1/embed', { texts: ['a'] }, shapes.embed, { ...o, ...more });
  it('sends the key and the request id, and returns a checked answer', async () => {
    let seen: Record<string, unknown> = {};
    const url = await serve((req, res) => { seen = req.headers; json(200, good)(req, res); });
    expect(await embed(createAi({ url, key, logger }))).toEqual(good);
    expect(seen).toMatchObject({ 'x-ai-key': key, 'x-request-id': 'request-1' });
  });
  it.each([
    ['is off without a key', undefined, json(200, good), 'off'],
    ['refuses an answer with a wrong shape', key, json(200, { vectors: 'many' }), 'unavailable'],
    ['refuses an answer that is not JSON', key, json(200, '<html>'), 'unavailable'],
    ['tells a refused input apart from a breakdown', key, json(422, { error: { code: 'UNKNOWN_PROMPT' } }), 'refused'],
    ['handles a busy service', key, json(503, { error: { code: 'BUSY' } }), 'unavailable'],
    ['does not follow a redirect to another address', key, ((_q, res) => { res.writeHead(302, { location: 'http://example.test' }).end(); }) as RequestListener, 'unavailable'],
  ] as const)('%s', async (_name, k, answer, code) => {
    const url = await serve(answer);
    await expect(embed(createAi({ url, key: k, logger }))).rejects.toMatchObject({ code });
  });
  it('stops waiting after its time limit, when the person leaves, and when nobody answers', async () => {
    const url = await serve(() => { /* never answers */ }), ai = createAi({ url, key, logger });
    await expect(embed(ai, { timeoutMs: 50 })).rejects.toMatchObject({ code: 'unavailable' });
    const left = new AbortController();
    setTimeout(() => left.abort(), 30);
    await expect(embed(ai, { signal: left.signal })).rejects.toMatchObject({ code: 'cancelled' });
    await expect(embed(createAi({ url: 'http://localhost:1', key, logger }))).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('report client', () => {
  it('is off without settings, and never shows details of a breakdown', async () => {
    await expect(createAnalytics({ logger }).post('/x', {}, 'r')).rejects.toMatchObject({ code: 'REPORTS_OFF', status: 503 });
    const url = await serve(json(500, { detail: 'Traceback: secret' }));
    await expect(createAnalytics({ url, key, logger }).post('/x', {}, 'r')).rejects.toMatchObject({ code: 'REPORTS_UNAVAILABLE', message: expect.not.stringContaining('Traceback') });
  });
});

describe('limits', () => {
  it('counts for each key, starts again after the time, and can be reset', async () => {
    const l = memoryLimiter();
    expect([await l.hit('a', 60), await l.hit('a', 60), await l.hit('b', 60)]).toEqual([1, 2, 1]);
    await l.reset('a');
    expect(await l.hit('a', 60)).toBe(1);
  });
  it('uses Redis with an expiry, so a counter can never stay forever', async () => {
    const calls: unknown[][] = [];
    const spy: any = new Proxy({}, { get: (_t, name) => (name === 'then' ? undefined : (...args: unknown[]) => { calls.push([name, ...args]); return name === 'multi' ? spy : name === 'exec' ? Promise.resolve([3, 1]) : name === 'eval' ? Promise.resolve(3) : name === 'incr' || name === 'expire' || name === 'set' ? spy : Promise.resolve(3); }) });
    expect(Number(await redisLimiter(spy).hit('login:x', 900))).toBe(3);
    expect(JSON.stringify(calls)).toContain('900');
    await redisLimiter(spy).reset('login:x');
    expect(JSON.stringify(calls.at(-1))).toContain('login:x');
  });
});
