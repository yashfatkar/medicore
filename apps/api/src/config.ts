import { z } from 'zod';
import { withSecretFiles } from './secrets.js';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  JWT_SECRET: z.string().min(32),
  // Secure cookies need HTTPS. Turn off only on your own computer.
  COOKIE_SECURE: z.stringbool().default(true),
  // The report service. Without both settings, reports are off and the rest works.
  ANALYTICS_URL: z.preprocess((v) => v || undefined, z.url().optional()),
  ANALYTICS_KEY: z.preprocess((v) => v || undefined, z.string().min(32).optional()),
  // The AI service. Without both settings the assistant shows passages only.
  AI_URL: z.preprocess((v) => v || undefined, z.url().optional()),
  AI_KEY: z.preprocess((v) => v || undefined, z.string().min(32).optional()),
  AI_QUESTIONS_PER_10_MINUTES: z.coerce.number().int().min(1).default(30),
  // The other hospital and the message provider. Without them, sharing and messages are off.
  PARTNER_URL: z.preprocess((v) => v || undefined, z.url().optional()),
  PARTNER_KEY: z.preprocess((v) => v || undefined, z.string().min(32).optional()),
  WEBHOOK_SECRET: z.preprocess((v) => v || undefined, z.string().min(32).optional()),
  // The API documentation at /api/v1/docs.
  API_DOCS: z.stringbool().default(true),
  // For demos only: check in patients before the day of the appointment.
  ALLOW_EARLY_CHECK_IN: z.stringbool().default(false),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(withSecretFiles(env));
  if (!parsed.success) {
    // Name the bad settings, but never print their values: they may be secrets.
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))].join(', ');
    throw new Error(`Invalid or missing environment settings: ${names}`);
  }
  return parsed.data;
}
