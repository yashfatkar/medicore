import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { withSecretFiles } from '../secrets.js';

const LOCK_ID = 7203001; // any fixed number: stops two migration runs overlapping

export interface MigrateOptions { ownerUrl: string; appPassword: string; backupPassword?: string; dir?: string }

export async function migrate({ ownerUrl, appPassword, backupPassword, dir = path.resolve('migrations') }: MigrateOptions) {
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  const applied: string[] = [];
  try {
    await db.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    const { rowCount } = await db.query(`SELECT 1 FROM pg_roles WHERE rolname = 'medicore_app'`);
    if (!rowCount) await db.query('CREATE ROLE medicore_app');
    await db.query(`ALTER ROLE medicore_app LOGIN PASSWORD ${db.escapeLiteral(appPassword)}`);
    // Can read, and create a database of its own to try a backup. Without a password nobody can log in with it.
    const backup = await db.query(`SELECT 1 FROM pg_roles WHERE rolname = 'medicore_backup'`);
    if (!backup.rowCount) await db.query('CREATE ROLE medicore_backup NOLOGIN');
    if (backupPassword) await db.query(`ALTER ROLE medicore_backup LOGIN CREATEDB PASSWORD ${db.escapeLiteral(backupPassword)}`);

    await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Map((await db.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name, r.checksum]));

    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      // Normalise Windows line endings so the checksum is the same everywhere.
      const sql = (await readFile(path.join(dir, name), 'utf8')).replace(/\r\n/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      if (done.has(name)) {
        if (done.get(name) !== checksum) {
          throw new Error(`${name} was edited after it was applied. Add a new migration instead.`);
        }
        continue;
      }
      try {
        await db.query('BEGIN');
        await db.query(sql);
        await db.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
        await db.query('COMMIT');
      } catch (err) {
        await db.query('ROLLBACK');
        throw new Error(`Migration ${name} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await db.end(); // also releases the lock
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { OWNER_DATABASE_URL: ownerUrl, APP_DB_PASSWORD: appPassword, BACKUP_DB_PASSWORD: backupPassword } = withSecretFiles();
  if (!ownerUrl || !appPassword) throw new Error('Set OWNER_DATABASE_URL and APP_DB_PASSWORD');
  const applied = await migrate({ ownerUrl, appPassword, backupPassword });
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is already up to date');
}
