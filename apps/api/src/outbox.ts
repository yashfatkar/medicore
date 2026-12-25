// Shared delivery rules for messages and record exchanges.
import type pg from 'pg';
import type { Logger } from 'pino';
import { one, type Row } from './db.js';
import { PartnerError } from './partner.js';

type Table = 'messages' | 'record_exchanges';
export type Outcome = { status: 'sent'; set?: Record<string, unknown> } | { status: 'skipped'; note: string };

const WAITS = [10, 30, 120, 600, 1800, 7200]; // seconds before attempt 2, 3, 4...
export const MAX_ATTEMPTS = WAITS.length + 1;

/**
 * Takes the next due row. The row is "leased" for a minute: if this worker stops halfway, another one
 * continues later. Because the partner gets the same key again, a repeat does nothing twice.
 */
const claim = (pool: pg.Pool, table: Table) => one(pool, `UPDATE ${table} SET status = 'sending', attempts = attempts + 1, locked_until = now() + interval '1 minute'
  WHERE id = (SELECT id FROM ${table} WHERE (status = 'queued' AND next_attempt_at <= now()) OR (status = 'sending' AND locked_until < now())
    ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);

/** Only the current holder of the lease may finish the row. */
async function finish(pool: pg.Pool, table: Table, row: Row, set: Record<string, unknown>) {
  const cols = Object.keys(set);
  await pool.query(`UPDATE ${table} SET locked_until = NULL, ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}
    WHERE id = $1 AND attempts = $2 AND status = 'sending'`, [row.id, row.attempts, ...Object.values(set)]);
}

export async function deliverDue(pool: pg.Pool, logger: Logger, table: Table, send: (row: Row) => Promise<Outcome>, limit = 50) {
  const count = { sent: 0, skipped: 0, retried: 0, failed: 0 };
  for (let n = 0; n < limit; n++) {
    const row = await claim(pool, table);
    if (!row) break;
    try {
      if (row.attempts > MAX_ATTEMPTS) throw new PartnerError('gave_up', false);
      const out = await send(row);
      await finish(pool, table, row, { status: out.status, finished_at: new Date(), note: out.status === 'skipped' ? out.note : null, ...(out.status === 'sent' ? out.set : {}) });
      count[out.status]++;
    } catch (err) {
      const known = err instanceof PartnerError ? err : null;
      // An unknown error is a fault in our own code or database. Keep the row and look at the log.
      logger.warn({ table, id: row.id, attempt: row.attempts, code: known?.code, err: known ? undefined : err }, 'delivery failed');
      if ((known && !known.retry) || row.attempts >= MAX_ATTEMPTS) {
        await finish(pool, table, row, { status: 'failed', finished_at: new Date(), note: known?.code ?? 'internal_error' });
        count.failed++;
        continue;
      }
      const wait = Math.max(known?.waitSeconds ?? 0, WAITS[row.attempts - 1]! * (0.8 + Math.random() * 0.4));
      await finish(pool, table, row, { status: 'queued', next_attempt_at: new Date(Date.now() + wait * 1000), note: known?.code ?? 'internal_error' });
      count.retried++;
      if (known && known.code !== 'answer_too_large') break; // the partner has a problem: stop this round, do not push harder
    }
  }
  return count;
}
