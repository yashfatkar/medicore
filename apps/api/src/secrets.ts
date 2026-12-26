import { readFileSync } from 'node:fs';

/** Only these. Other programs use names that end in _FILE for something else. */
const SECRETS = ['DATABASE_URL', 'OWNER_DATABASE_URL', 'APP_DB_PASSWORD', 'BACKUP_DB_PASSWORD', 'JWT_SECRET', 'ANALYTICS_KEY', 'AI_KEY', 'PARTNER_KEY', 'WEBHOOK_SECRET', 'ALERT_WEBHOOK_URL', 'DEMO_PASSWORD'];

/**
 * Reads secrets from files: JWT_SECRET_FILE=/run/secrets/jwt_secret sets JWT_SECRET.
 * Files do not show up in "docker inspect", in process lists or in crash reports.
 */
export function withSecretFiles(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const key of SECRETS) {
    const name = `${key}_FILE`, file = env[name];
    if (!file) continue;
    if (env[key]) throw new Error(`Set ${key} or ${name}, not both`);
    try { out[key] = readFileSync(file, 'utf8').trim(); } catch { throw new Error(`${name}: the file cannot be read`); }
    if (!out[key]) throw new Error(`${name}: the file is empty`);
  }
  return out;
}
