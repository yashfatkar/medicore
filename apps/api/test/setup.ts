import pg from 'pg';
import { migrate } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';

// Tests use a separate database that is dropped and rebuilt every time.
function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}`);
  return value;
}
export const ownerUrl = need('TEST_OWNER_DATABASE_URL');
export const appPassword = need('APP_DB_PASSWORD');
export const DEMO_PASSWORD = 'test-only-password';
const dbName = new URL(ownerUrl).pathname.slice(1);
if (!/^\w+_test$/.test(dbName)) throw new Error('The test database name must end in _test');

const app = new URL(ownerUrl);
app.username = 'medicore_app';
app.password = encodeURIComponent(appPassword);
export const appUrl = app.href; // the restricted login the API uses

export async function rebuildDatabase() {
  const adminUrl = new URL(ownerUrl);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  await migrate({ ownerUrl, appPassword });
  await seed(ownerUrl, DEMO_PASSWORD);
}
