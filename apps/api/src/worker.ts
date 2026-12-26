// Background jobs. Runs beside the API, from the same image. Several copies can run at once.
import { writeFile } from 'node:fs/promises';
import pg from 'pg';
import { pino } from 'pino';
import { z } from 'zod';
import { expireRuns } from './agent/run.js';
import { createAi } from './ai/client.js';
import { indexKnowledge } from './ai/knowledge.js';
import { deliverExchanges } from './exchange.js';
import { deliverMessages, queueReminders } from './messages.js';
import { createWatch, sendTo } from './ops/watch.js';
import { expireOffers } from './scheduling.js';
import { withSecretFiles } from './secrets.js';

const optional = <T extends z.ZodType>(s: T) => z.preprocess((v) => v || undefined, s.optional());
const env = z.object({
  DATABASE_URL: z.url(), LOG_LEVEL: z.string().default('info'), SWEEP_SECONDS: z.coerce.number().min(1).default(10),
  PARTNER_URL: optional(z.url()), PARTNER_KEY: optional(z.string().min(32)),
  AI_URL: optional(z.url()), AI_KEY: optional(z.string().min(32)),
  ALERT_WEBHOOK_URL: optional(z.url()),
}).safeParse(withSecretFiles());
if (!env.success) throw new Error(`Invalid or missing environment settings: ${env.error.issues.map((i) => i.path.join('.')).join(', ')}`);
const { LOG_LEVEL, DATABASE_URL, SWEEP_SECONDS, PARTNER_URL, PARTNER_KEY, AI_URL, AI_KEY, ALERT_WEBHOOK_URL } = env.data;
const logger = pino({ level: LOG_LEVEL, base: { service: 'worker' } });
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 });
pool.on('error', (err) => logger.error({ err }, 'idle database connection failed'));

const jobs: Record<string, () => Promise<unknown>> = {
  offers: () => expireOffers(pool),
  reminders: () => queueReminders(pool),
  helper: () => expireRuns(pool),
  watch: createWatch(pool, logger, { send: ALERT_WEBHOOK_URL ? sendTo(ALERT_WEBHOOK_URL) : undefined }),
};
if (PARTNER_URL && PARTNER_KEY) {
  const partner = { url: PARTNER_URL, key: PARTNER_KEY };
  jobs.messages = () => deliverMessages(pool, logger, partner);
  jobs.exchanges = () => deliverExchanges(pool, logger, partner);
} else logger.warn('messages and record exchange are off: PARTNER_URL or PARTNER_KEY is missing');

if (AI_URL && AI_KEY) {
  const ai = createAi({ url: AI_URL, key: AI_KEY, logger });
  jobs.knowledge = () => indexKnowledge(pool, logger, ai);
}

let stopping = false;
let wake = () => {};
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { stopping = true; wake(); });
const busy = (r: unknown) => (typeof r === 'number' ? r > 0 : Object.values(r as object).some((n) => n > 0));

logger.info({ jobs: Object.keys(jobs) }, 'worker started');
while (!stopping) {
  let healthy = true;
  for (const [job, run] of Object.entries(jobs)) {
    if (stopping) break;
    try {
      const result = await run();
      if (busy(result)) logger.info({ job, result }, 'job done');
    } catch (err) {
      // One broken job does not stop the others. Nothing is lost: unfinished work stays in the database.
      healthy = false;
      logger.error({ job, err }, 'job failed; trying again soon');
    }
  }
  if (healthy) await writeFile('/tmp/worker-alive', new Date().toISOString()); // read by the health check
  if (!stopping) await new Promise<void>((r) => { const t = setTimeout(r, SWEEP_SECONDS * 1000); wake = () => { clearTimeout(t); r(); }; });
}
await pool.end();
logger.info('worker stopped');
