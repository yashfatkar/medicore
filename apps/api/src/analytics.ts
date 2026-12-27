// Client for the Python report service.
import type { Logger } from 'pino';
import { AppError } from './errors.js';

export interface Analytics { post(path: string, body: object | Buffer, requestId: string): Promise<unknown> }
interface Options { url?: string; key?: string; logger: Logger; timeoutMs?: number; maxAtOnce?: number }

const unavailable = () => new AppError(503, 'REPORTS_UNAVAILABLE', 'Reports are not available right now. Everything else keeps working');

export function createAnalytics({ url, key, logger, timeoutMs = 8000, maxAtOnce = 6 }: Options): Analytics {
  // The Reports page asks for 4 at once, so the limit must be above 4 and below the size of the database pool.
  let running = 0;
  return {
    async post(path, body, requestId) {
      if (!url || !key) throw new AppError(503, 'REPORTS_OFF', 'Reports are switched off');
      // A slow report service must not use up all database connections.
      if (running >= maxAtOnce) throw new AppError(503, 'REPORTS_BUSY', 'Other reports are running. Try again in a moment');
      running++;
      try {
        const file = Buffer.isBuffer(body);
        const res = await fetch(new URL(path, url), {
          method: 'POST', signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
          headers: { 'x-analytics-key': key, 'x-request-id': requestId, 'content-type': file ? 'text/csv' : 'application/json' },
          body: file ? new Uint8Array(body) : JSON.stringify(body),
        });
        const json = await res.json() as { error?: { message?: string } };
        if (res.ok) return json;
        // Only a problem with the person's own file is passed on. Anything else is our fault, not theirs.
        if (res.status === 422 && file) throw new AppError(422, 'FILE_PROBLEM', json.error?.message ?? 'The file cannot be used');
        logger.error({ requestId, path, status: res.status, problem: json.error }, 'report service refused');
        throw unavailable();
      } catch (err) {
        if (err instanceof AppError) throw err;
        logger.error({ requestId, path, err }, 'report service failed');
        throw unavailable();
      } finally { running--; }
    },
  };
}
