// Delivery reports from the message provider. There is no login here, so the signature is the only proof.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import type pg from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';
import { AppError } from './errors.js';

const MAX_AGE_SECONDS = 300;
/** The time is part of the signature, so an old report cannot be recorded and sent again later. */
export const sign = (secret: string, time: number, body: string | Buffer) => createHmac('sha256', secret).update(`${time}.`).update(body).digest('hex');

export function isGenuine(secret: string, header: string | undefined, body: Buffer, now = Date.now()): boolean {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!m || Math.abs(now / 1000 - Number(m[1])) > MAX_AGE_SECONDS) return false;
  return timingSafeEqual(Buffer.from(sign(secret, Number(m[1]), body), 'hex'), Buffer.from(m[2]!, 'hex'));
}

export const report = z.object({ messageId: z.uuid(), status: z.enum(['delivered', 'undelivered']) });

export function webhookRoutes(pool: pg.Pool, logger: Logger, secret: string | undefined) {
  return Router().post('/webhooks/messages', async (req, res) => {
    // The exact bytes are needed for the signature, so this path is not parsed as JSON before.
    if (!secret || !Buffer.isBuffer(req.body) || !isGenuine(secret, req.get('x-signature'), req.body)) {
      throw new AppError(401, 'BAD_SIGNATURE', 'The signature is missing, wrong or too old');
    }
    let json: unknown;
    try { json = JSON.parse(req.body.toString('utf8')); } catch { throw new AppError(400, 'BAD_REQUEST', 'Request could not be read'); }
    const r = report.safeParse(json);
    if (!r.success) throw new AppError(400, 'VALIDATION_ERROR', 'Some values are missing or invalid');
    const ok = r.data.status === 'delivered';
    // A report can come twice, or before we noted "sent". Both are fine: only open messages change.
    const done = await pool.query(`UPDATE messages SET status = $2, note = $3, finished_at = now(), locked_until = NULL
      WHERE id = $1 AND status IN ('sending', 'sent')`, [r.data.messageId, ok ? 'delivered' : 'failed', ok ? null : 'not_delivered']);
    if (!done.rowCount) logger.info({ messageId: r.data.messageId }, 'delivery report changed nothing');
    res.status(204).end();
  });
}
