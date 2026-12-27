// Counts requests in memory and adds them to the database from time to time. Several copies of the API can run.
import type pg from 'pg';
import type { Logger } from 'pino';

const AREAS = new Set(['auth', 'patients', 'departments', 'staff', 'providers', 'time-off', 'appointments', 'waitlist', 'encounters', 'prescriptions', 'lab-orders', 'invoices', 'reports', 'messages', 'assistant', 'documents', 'ai', 'agent', 'mcp', 'audit-logs', 'webhooks', 'ops']);
interface Count { minute: string; area: string; requests: number; errors: number; ms: number; slowest: number }

export function createStats(pool: pg.Pool, logger: Logger) {
  let counts = new Map<string, Count>();
  const add = (c: Count) => {
    const key = `${c.minute} ${c.area}`, x = counts.get(key);
    if (!x) counts.set(key, c);
    else { x.requests += c.requests; x.errors += c.errors; x.ms += c.ms; x.slowest = Math.max(x.slowest, c.slowest); }
  };
  return {
    record(path: string, status: number, ms: number) {
      const part = /^\/api\/v1\/([a-z-]+)/.exec(path)?.[1];
      if (!part) return; // health checks are not counted
      const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
      add({ minute, area: AREAS.has(part) ? part : 'other', requests: 1, errors: status >= 500 ? 1 : 0, ms: Math.round(ms), slowest: Math.round(ms) });
    },
    async flush() {
      const waiting = [...counts.values()];
      if (!waiting.length) return;
      counts = new Map();
      try {
        await pool.query(`INSERT INTO request_stats (minute, area, requests, errors, total_ms, slowest_ms)
          SELECT * FROM jsonb_to_recordset($1) AS x (minute timestamptz, area text, requests int, errors int, ms bigint, slowest int)
          ON CONFLICT (minute, area) DO UPDATE SET requests = request_stats.requests + excluded.requests, errors = request_stats.errors + excluded.errors,
            total_ms = request_stats.total_ms + excluded.total_ms, slowest_ms = greatest(request_stats.slowest_ms, excluded.slowest_ms)`, [JSON.stringify(waiting)]);
      } catch (err) {
        // The errors of an outage are exactly the ones that matter, so they are kept until the database is back.
        logger.warn({ err }, 'request numbers not saved yet');
        const old = Date.now() - 6 * 3_600_000;
        for (const c of waiting) if (Date.parse(c.minute) > old) add(c);
      }
    },
  };
}
export type Stats = ReturnType<typeof createStats>;
