// Creates the first hospital and its administrator on a new production system, where no demo data exists.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { z } from 'zod';
import { hashPassword } from '../passwords.js';
import { withSecretFiles } from '../secrets.js';

const env = z.object({ OWNER_DATABASE_URL: z.string().min(1), HOSPITAL_CODE: z.string().regex(/^[A-Z]{2,6}$/), HOSPITAL_NAME: z.string().trim().min(3).max(200), ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email()), ADMIN_NAME: z.string().trim().min(3).max(200) }).safeParse(withSecretFiles());
if (!env.success) throw new Error(`Missing or wrong: ${env.error.issues.map((i) => i.path.join('.')).join(', ')}`);
const e = env.data, password = randomBytes(15).toString('base64url');
const db = new pg.Client({ connectionString: e.OWNER_DATABASE_URL });
await db.connect();
try {
  await db.query('BEGIN');
  const { rows: [h] } = await db.query('INSERT INTO hospitals (code, name) VALUES ($1, $2) RETURNING id', [e.HOSPITAL_CODE, e.HOSPITAL_NAME]);
  const { rows: [u] } = await db.query('INSERT INTO users (hospital_id, email, password_hash) VALUES ($1, $2, $3) RETURNING id', [h.id, e.ADMIN_EMAIL, await hashPassword(password)]);
  await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'administrator')`, [u.id]);
  await db.query('INSERT INTO staff (hospital_id, user_id, full_name) VALUES ($1, $2, $3)', [h.id, u.id, e.ADMIN_NAME]);
  await db.query(`INSERT INTO audit_logs (hospital_id, action, entity_type, entity_id, outcome, reason) VALUES ($1, 'hospital.create', 'hospital', $1, 'allowed', 'command')`, [h.id]);
  await db.query('COMMIT');
  console.log(`Created ${e.HOSPITAL_NAME}.\nAdministrator: ${e.ADMIN_EMAIL}\nPassword (shown only now, store it in a password manager): ${password}`);
} catch (err) {
  await db.query('ROLLBACK');
  if ((err as { code?: string }).code === '23505') { console.error('This hospital or this email exists already. Nothing was changed'); process.exitCode = 1; } else throw err;
} finally { await db.end(); }
