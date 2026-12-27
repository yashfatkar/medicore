// Search in approved documents, and the worker job that prepares them.
import type pg from 'pg';
import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import type { Me } from '../access.js';
import { one, rows, transaction, type Queryable } from '../db.js';
import { AiProblem, shapes, type AiClient } from './client.js';

export interface Passage { documentId: string; title: string; source: string; version: number; heading: string; text: string; score: number }
export const contentHash = (title: string, body: string) => createHash('sha256').update(`${title.trim()}\0${body.trim()}`).digest('hex');

/**
 * WHO MAY SEARCH WHAT. This filter is part of every search, before anything is ranked, so a passage of another
 * hospital, another role, an old version, or a withdrawn, expired or suspicious text can never reach a model.
 */
const ALLOWED = `d.hospital_id = $1 AND d.audience && $2::text[]::user_role[] AND d.status = 'approved'
  AND (d.retain_until IS NULL OR d.retain_until >= current_date) AND c.document_version = d.version AND NOT c.flagged`;
const COLUMNS = 'd.id AS document_id, d.title, d.source, d.version, c.heading, c.body AS text';

export const searchByMeaning = (db: Queryable, me: Me, model: string, vector: number[], minScore: number, limit = 4) => rows(db, `
  SELECT * FROM (SELECT ${COLUMNS}, similarity_of(e.vector, $4::real[]) AS score, c.position
    FROM knowledge_chunks c JOIN knowledge_documents d ON d.id = c.document_id JOIN chunk_embeddings e ON e.chunk_id = c.id AND e.model = $3
    WHERE ${ALLOWED}) x WHERE score >= $5 ORDER BY score DESC, document_id, position LIMIT $6`,
[me.hospitalId, me.roles, model, vector, minScore, limit]) as Promise<Passage[]>;

/** Works without the AI service. Finds passages that share words with the question. */
export const searchByWords = (db: Queryable, me: Me, question: string, limit = 3) => rows(db, `
  WITH q AS (SELECT nullif(replace(plainto_tsquery('english', $3)::text, '&', '|'), '')::tsquery AS words)
  SELECT ${COLUMNS}, ts_rank(to_tsvector('english', c.heading || ' ' || c.body), q.words) AS score
  FROM q, knowledge_chunks c JOIN knowledge_documents d ON d.id = c.document_id
  WHERE ${ALLOWED} AND to_tsvector('english', c.heading || ' ' || c.body) @@ q.words
  ORDER BY score DESC, d.id, c.position LIMIT $4`, [me.hospitalId, me.roles, question, limit]) as Promise<Passage[]>;

const opts = (id: string) => ({ requestId: `index-${id}`, timeoutMs: 60_000 });

/**
 * Worker job. Step 1 cuts new or changed documents into passages. Step 2 creates missing vectors in small
 * batches. Each batch is saved at once, so after a stop the job continues where it was.
 */
export async function indexKnowledge(pool: pg.Pool, logger: Logger, ai: AiClient): Promise<{ documents: number; passages: number }> {
  const count = { documents: 0, passages: 0 };
  try {
    for (; count.documents < 50; count.documents++) {
      const found = await transaction(pool, async (db) => {
        const d = await one(db, `SELECT id, hospital_id, title, body, version FROM knowledge_documents
          WHERE status = 'approved' AND indexed_version < version AND (index_retry_at IS NULL OR index_retry_at <= now())
          ORDER BY updated_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
        if (!d) return false;
        let chunks: { heading: string; text: string; hash: string; flagged: boolean }[], note: string | null = null;
        try {
          ({ chunks } = await ai.call('/v1/prepare', { title: d.title, text: d.body }, shapes.prepare, opts(d.id)));
        } catch (err) {
          if (!(err instanceof AiProblem) || err.code !== 'refused') throw err;
          chunks = []; note = 'no_text'; // repeating will not help: a person has to change the document
        }
        await db.query('DELETE FROM knowledge_chunks WHERE document_id = $1', [d.id]);
        for (const [n, c] of chunks.entries()) {
          await db.query(`INSERT INTO knowledge_chunks (hospital_id, document_id, document_version, position, heading, body, hash, flagged) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [d.hospitalId, d.id, d.version, n, c.heading, c.text, c.hash, c.flagged]);
        }
        await db.query('UPDATE knowledge_documents SET indexed_version = $2, index_note = $3 WHERE id = $1', [d.id, d.version, note]);
        return true;
      });
      if (!found) break;
    }
    const { embedModel } = await ai.call('/v1/info', null, shapes.info, opts('info-call'));
    for (let batch = 0; batch < 20; batch++) {
      const missing = await rows(pool, `SELECT c.id, d.title, c.heading, c.body FROM knowledge_chunks c JOIN knowledge_documents d ON d.id = c.document_id
        WHERE d.status = 'approved' AND NOT c.flagged AND NOT EXISTS (SELECT 1 FROM chunk_embeddings e WHERE e.chunk_id = c.id AND e.model = $1) ORDER BY c.id LIMIT 16`, [embedModel]);
      if (!missing.length) break;
      const out = await ai.call('/v1/embed', { texts: missing.map((c) => `${c.title}. ${c.heading}. ${c.body}`) }, shapes.embed, opts(missing[0]!.id));
      if (out.embedModel !== embedModel || out.vectors.length !== missing.length) throw new AiProblem('unavailable');
      await pool.query(`INSERT INTO chunk_embeddings (chunk_id, model, vector) SELECT x.id, $2, ARRAY(SELECT jsonb_array_elements_text(x.vector)::real)
        FROM jsonb_to_recordset($1::jsonb) AS x (id uuid, vector jsonb) WHERE EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.id = x.id) ON CONFLICT DO NOTHING`,
      [JSON.stringify(missing.map((c, i) => ({ id: c.id, vector: out.vectors[i] }))), embedModel]);
      count.passages += missing.length;
    }
  } catch (err) {
    // The AI service may be off or starting. The documents stay marked, and the next round continues.
    if (!(err instanceof AiProblem)) throw err;
    if (err.code !== 'off') logger.warn({ code: err.code }, 'documents wait for the AI service');
  }
  return count;
}
