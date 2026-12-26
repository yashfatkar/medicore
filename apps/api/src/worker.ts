// Background jobs. Runs beside the API, from the same image.
import { writeFile } from 'node:fs/promises';
import pg from 'pg';
import { pino } from 'pino';
import { z } from 'zod';
import { expireOffers } from './scheduling.js';

const env = z.object({ DATABASE_URL: z.url(), LOG_LEVEL: z.string().default('info'), SWEEP_SECONDS: z.coerce.number().min(1).default(30) })
  .safeParse(process.env);
if (!env.success) throw new Error(`Invalid or missing environment settings: ${env.error.issues.map((i) => i.path.join('.')).join(', ')}`);
const logger = pino({ level: env.data.LOG_LEVEL, base: { service: 'worker' } });
const pool = new pg.Pool({ connectionString: env.data.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 });
pool.on('error', (err) => logger.error({ err }, 'idle database connection failed'));

let stopping = false;
let wake = () => {};
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { stopping = true; wake(); });

logger.info('worker started');
while (!stopping) {
  try {
    const expired = await expireOffers(pool);
    if (expired) logger.info({ expired }, 'waiting-list offers expired');
    await writeFile('/tmp/worker-alive', new Date().toISOString()); // read by the health check
  } catch (err) {
    logger.error({ err }, 'sweep failed; trying again soon'); // nothing is lost: unfinished work stays in the database
  }
  if (!stopping) await new Promise<void>((r) => { const t = setTimeout(r, env.data.SWEEP_SECONDS * 1000); wake = () => { clearTimeout(t); r(); }; });
}
await pool.end();
logger.info('worker stopped');
