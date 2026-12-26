import pg from 'pg';
import { pino } from 'pino';
import { createClient } from 'redis';
import { createAi } from './ai/client.js';
import { createAnalytics } from './analytics.js';
import { createApi } from './api.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createStats } from './ops/stats.js';
import { redisLimiter } from './rate-limit.js';

const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL });

const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 15, connectionTimeoutMillis: 2000 });
pool.on('error', (err) => logger.error({ err }, 'idle database connection failed'));

const redis = createClient({ url: config.REDIS_URL, disableOfflineQueue: true });
redis.on('error', (err) => logger.warn({ err }, 'redis connection problem'));
// Keeps retrying in the background; /ready reports "down" until it connects.
redis.connect().catch((err) => logger.warn({ err }, 'redis not connected'));

const stats = createStats(pool, logger);
setInterval(() => void stats.flush(), 15_000).unref();

const app = createApp({
  logger, onRequest: stats.record,
  api: createApi({ pool, logger, limiter: redisLimiter(redis), jwtSecret: config.JWT_SECRET, cookieSecure: config.COOKIE_SECURE,
    analytics: createAnalytics({ url: config.ANALYTICS_URL, key: config.ANALYTICS_KEY, logger }),
    ai: createAi({ url: config.AI_URL, key: config.AI_KEY, logger }), aiPerTenMinutes: config.AI_QUESTIONS_PER_10_MINUTES,
    partner: config.PARTNER_URL && config.PARTNER_KEY ? { url: config.PARTNER_URL, key: config.PARTNER_KEY } : undefined,
    webhookSecret: config.WEBHOOK_SECRET, docs: config.API_DOCS,
    allowEarlyCheckIn: config.ALLOW_EARLY_CHECK_IN }),
  checks: { database: () => pool.query('SELECT 1'), redis: () => redis.ping() },
});
const server = app.listen(config.PORT, (err?: Error) => {
  if (err) { logger.fatal({ err }, 'could not start'); process.exit(1); }
  logger.info({ port: config.PORT }, 'MediCore API started');
});

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(async () => {
    await stats.flush();
    await pool.end().catch(() => {});
    redis.destroy();
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
