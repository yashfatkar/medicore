import pg from 'pg';

pg.types.setTypeParser(pg.types.builtins.INT8, Number);     // money in paise fits safely
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);   // keep "1985-04-12"; no time zone shift

export type Row = Record<string, any>;
export type Queryable = Pick<pg.Pool, 'query'>;

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Runs SQL and returns rows with camelCase names. */
export async function rows(db: Queryable, sql: string, values: unknown[] = []): Promise<Row[]> {
  const result = await db.query(sql, values);
  return result.rows.map((r: Row) => Object.fromEntries(Object.entries(r).map(([k, v]) => [camel(k), v])));
}
export async function one(db: Queryable, sql: string, values: unknown[] = []): Promise<Row | undefined> {
  return (await rows(db, sql, values))[0];
}

/** Runs work in a transaction. Deadlocks are safe to repeat, because nothing was saved. */
export async function transaction<T>(pool: pg.Pool, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const db = await pool.connect();
    // When the database stops in the middle, the connection reports it twice. Without a listener, the second report would end the process.
    const quiet = () => {};
    db.on('error', quiet);
    let broken: Error | undefined;
    try {
      await db.query('BEGIN');
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (err) {
      await db.query('ROLLBACK').catch((e: Error) => { broken = e; });
      const code = (err as { code?: string }).code;
      if ((code !== '40P01' && code !== '40001') || attempt >= 5) throw err;
    } finally {
      db.off('error', quiet);
      db.release(broken);
    }
    await new Promise((r) => setTimeout(r, Math.random() * 40 * attempt));
  }
}

export async function nextNumber(db: Queryable, hospitalId: string, kind: 'patient' | 'invoice') {
  const row = await one(db, `
    WITH n AS (
      INSERT INTO hospital_counters (hospital_id, kind, value) VALUES ($1, $2, 1)
      ON CONFLICT (hospital_id, kind) DO UPDATE SET value = hospital_counters.value + 1 RETURNING value)
    SELECT h.code, n.value FROM n, hospitals h WHERE h.id = $1`, [hospitalId, kind]);
  return `${row!.code}-${kind === 'patient' ? 'P' : 'INV-'}${String(row!.value).padStart(6, '0')}`;
}
