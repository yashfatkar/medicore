// Writes new random secrets for compose.prod.yaml into the folder "secrets". Existing files are never changed.
//   docker run --rm -v "${PWD}:/work" -w /work node:22-slim node scripts/new-secrets.mjs
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';

const hex = (n = 32) => randomBytes(n).toString('hex');
if (existsSync('secrets/jwt_secret')) { console.log('The folder "secrets" exists already. Nothing was changed'); process.exit(0); }
mkdirSync('secrets', { recursive: true });
const owner = hex(24), app = hex(24);
const all = {
  owner_db_password: owner, owner_database_url: `postgres://medicore_owner:${owner}@postgres:5432/medicore`,
  app_db_password: app, database_url: `postgres://medicore_app:${app}@postgres:5432/medicore`, backup_db_password: hex(24),
  jwt_secret: hex(), analytics_key: hex(), ai_key: hex(), partner_key: hex(), webhook_secret: hex(), backup_key: hex(),
  ai_api_key: '', // only for a paid model
};
for (const [name, value] of Object.entries(all)) writeFileSync(`secrets/${name}`, value);
// The folder is closed for other people of the computer. The files must be readable for the users inside the containers.
try { chmodSync('secrets', 0o700); } catch { /* Windows */ }
console.log(`Written: ${Object.keys(all).length} files in "secrets".\nKeep a copy of "backup_key" in another safe place: without it, no backup can be read.`);
