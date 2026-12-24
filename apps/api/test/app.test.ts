import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const logger = pino({ level: 'silent' });
const up = async () => 1;

describe('API shell', () => {
  it('reports healthy and ready', async () => {
    const app = createApp({ logger, checks: { database: up } });
    expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.checks).toEqual({ database: 'up' });
  });

  it('stays alive but not ready when a dependency fails, without leaking why', async () => {
    const app = createApp({ logger, checks: { database: async () => { throw new Error('secret-host'); }, redis: up } });
    expect((await request(app).get('/health')).status).toBe(200);
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks).toEqual({ database: 'down', redis: 'up' });
    expect(res.text).not.toContain('secret-host');
  });

  it('does not hang when a dependency never answers', async () => {
    const app = createApp({ logger, checks: { database: () => new Promise(() => {}) }, checkTimeoutMs: 50 });
    expect((await request(app).get('/ready')).status).toBe(503);
  });

  it('uses one error format with the request id', async () => {
    const app = createApp({ logger, checks: {} });
    const res = await request(app).get('/nope').set('x-request-id', 'test-request-1');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', requestId: 'test-request-1' });
  });

  it('rejects malformed JSON safely', async () => {
    const app = createApp({ logger, checks: {} });
    const res = await request(app).post('/x').set('content-type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('names a bad setting without printing its value', () => {
    expect(() => loadConfig({ DATABASE_URL: 'my-secret', REDIS_URL: 'redis://x', JWT_SECRET: 'short-secret' }))
      .toThrow(/^Invalid or missing environment settings: DATABASE_URL, JWT_SECRET$/);
  });
});
