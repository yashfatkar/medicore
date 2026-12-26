// Loads the sample documents. Running it again changes nothing.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { z } from 'zod';
import { contentHash } from '../ai/knowledge.js';
import { seedId } from './seed.js';
import { withSecretFiles } from '../secrets.js';

const ALL = ['patient', 'receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'administrator'] as const;
const manifest = z.strictObject({ version: z.string(), documents: z.array(z.strictObject({
  file: z.string().regex(/^[\w-]+\.md$/), hospital: z.enum(['BLR', 'PUN']), title: z.string().min(1), source: z.string().min(1),
  audience: z.union([z.literal('all').transform(() => [...ALL]), z.array(z.enum(ALL)).min(1)]), withdrawn: z.boolean().default(false),
})) });

export async function seedKnowledge(ownerUrl: string, dir = path.resolve('knowledge')) {
  const { documents } = manifest.parse(JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8')));
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  let added = 0;
  try {
    await db.query('BEGIN');
    for (const d of documents) {
      const body = (await readFile(path.join(dir, d.file), 'utf8')).replace(/\r\n/g, '\n').trim();
      const r = await db.query(`INSERT INTO knowledge_documents (id, hospital_id, title, source, audience, body, content_hash, status, approved_by)
        VALUES ($1, $2, $3, $4, $5::text[]::user_role[], $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
      [seedId(`knowledge:${d.file}`), seedId(`${d.hospital}:hospital`), d.title, d.source, d.audience, body, contentHash(d.title, body), d.withdrawn ? 'withdrawn' : 'approved', seedId(`${d.hospital}:user:admin.leela`)]);
      added += r.rowCount ?? 0;
    }
    await db.query('COMMIT');
    return added;
  } catch (err) { await db.query('ROLLBACK'); throw err; } finally { await db.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to add demo documents in production');
  const url = withSecretFiles().OWNER_DATABASE_URL;
  if (!url) throw new Error('Set OWNER_DATABASE_URL');
  const n = await seedKnowledge(url);
  console.log(n ? `Added ${n} sample documents. The worker prepares them in a moment` : 'The sample documents are already there');
}
