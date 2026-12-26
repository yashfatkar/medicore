import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type pg from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Me, Role } from './access.js';
import { one, transaction } from './db.js';
import { AppError, Denied, fromDatabase } from './errors.js';

export interface Reply { status: number; body: unknown; entityId?: string; patientId?: string; metadata?: object }
type About = Pick<Reply, 'entityId' | 'patientId' | 'metadata'>;
export const ok = (data: unknown, about: About = {}): Reply => ({ status: 200, body: { data }, ...about });
export const created = (data: unknown, about: About = {}): Reply => ({ status: 201, body: { data }, ...about });

export const pageQuery = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
/** Ask SQL for pageSize + 1 rows; the extra row only tells us that another page exists. */
export const limits = (q: { page: number; pageSize: number }) => [q.pageSize + 1, (q.page - 1) * q.pageSize];
export function paged(all: unknown[], q: { page: number; pageSize: number }, about: About = {}): Reply {
  const data = all.slice(0, q.pageSize);
  return { status: 200, body: { data, page: { page: q.page, pageSize: q.pageSize, hasMore: all.length > q.pageSize } },
    metadata: { returned: data.length }, ...about };
}

type Schema = z.ZodType;
type Out<S> = S extends Schema ? z.output<S> : undefined;
interface Spec<P, Q, B> {
  /** Audit name such as "patient.read". The part before the dot is the entity type. */
  action: string;
  /** 'any' = every logged-in user. */
  roles: Role[] | 'any';
  params?: P; query?: Q; body?: B;
  /** Requires an Idempotency-Key header; a repeated request returns the first answer. */
  idempotent?: boolean;
}
export interface Ctx<P = undefined, Q = undefined, B = undefined> {
  db: pg.PoolClient; me: Me; params: Out<P>; query: Out<Q>; body: Out<B>; res: Response;
}

export function parse<S extends Schema>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Some values are missing or invalid',
      result.error.issues.map((i) => ({ field: i.path.join('.'), problem: i.message })));
  }
  return result.data;
}

export async function writeAudit(db: Pick<pg.Pool, 'query'>, me: Me, action: string, outcome: string, requestId: string,
  about: About, reason?: string) {
  await db.query(`INSERT INTO audit_logs (hospital_id, actor_user_id, action, entity_type, entity_id, patient_id,
      outcome, reason, request_id, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
  [me.hospitalId, me.userId, action, action.split('.')[0], about.entityId ?? null, about.patientId ?? null,
    outcome, reason ?? null, requestId, JSON.stringify(about.metadata ?? {})]);
}

/** One protected address with its rules. The same object checks requests and writes the API documentation. */
export interface Endpoint { method: 'get' | 'post' | 'put' | 'patch' | 'delete'; path: string; spec: Spec<Schema | undefined, Schema | undefined, Schema | undefined>; streams: boolean }
export interface Observed { endpoint: Endpoint; status: number; body: unknown; error?: string }
/** `observe` is for tests: they compare every real answer with the documentation. */
export interface ApiDeps { pool: pg.Pool; logger: Logger; authenticate(req: Request): Promise<Me>; observe?(seen: Observed): void }

/**
 * Registers a protected endpoint. In one transaction it runs the handler and
 * writes the audit entry, so data is never changed or shown without a record.
 */
export function protectedRoutes({ pool, logger, authenticate, observe }: ApiDeps) {
  const router = Router();
  const endpoints: Endpoint[] = [];

  function route<P extends Schema | undefined = undefined, Q extends Schema | undefined = undefined,
    B extends Schema | undefined = undefined>(
    method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, spec: Spec<P, Q, B>,
    handler: (ctx: Ctx<P, Q, B>) => Promise<Reply>,
  ) {
    const endpoint: Endpoint = { method, path, spec, streams: false };
    endpoints.push(endpoint);
    router[method](path, async (req: Request, res: Response) => {
      const requestId = res.locals.requestId as string;
      const me = await authenticate(req);
      try {
        if (spec.roles !== 'any' && !spec.roles.some((r) => me.roles.includes(r))) {
          throw new Denied(403, 'FORBIDDEN', 'Your role does not allow this action', 'role_not_allowed');
        }
        const input = {
          params: (spec.params && parse(spec.params, req.params)) as Out<P>,
          query: (spec.query && parse(spec.query, req.query)) as Out<Q>,
          body: (spec.body && parse(spec.body, req.body ?? {})) as Out<B>,
        };
        const key = spec.idempotent ? req.get('idempotency-key') : undefined;
        if (spec.idempotent && !/^[\w-]{8,200}$/.test(key ?? '')) {
          throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header of 8 to 200 letters, digits, - or _');
        }

        const reply = await transaction(pool, async (db) => {
          if (key) {
            const hash = createHash('sha256').update(JSON.stringify([req.method, req.path, input.body])).digest('hex');
            // If the same key is being processed right now, this waits for it to finish.
            const mine = await db.query(`INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1, $2, $3)
              ON CONFLICT DO NOTHING`, [me.userId, key, hash]);
            if (!mine.rowCount) {
              const old = await one(db, 'SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2', [me.userId, key]);
              if (old!.requestHash !== hash) {
                throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different request');
              }
              res.setHeader('idempotent-replay', 'true');
              await writeAudit(db, me, spec.action, 'allowed', requestId, { metadata: { replay: true } });
              return { status: old!.responseCode as number, body: old!.responseBody };
            }
          }
          const out = await handler({ db, me, res, ...input });
          await writeAudit(db, me, spec.action, 'allowed', requestId, out);
          if (key) {
            await db.query('UPDATE idempotency_keys SET response_code = $3, response_body = $4 WHERE user_id = $1 AND key = $2',
              [me.userId, key, out.status, JSON.stringify(out.body)]);
          }
          return out;
        });
        observe?.({ endpoint, status: reply.status, body: reply.body });
        if (reply.status === 204) res.status(204).end();
        else res.status(reply.status).json(reply.body);
      } catch (err) {
        if (err instanceof Denied) {
          // The transaction was undone, so record the refusal separately.
          const id = z.uuid().safeParse(req.params.id).data;
          await writeAudit(pool, me, spec.action, 'denied', requestId, { entityId: id, ...err.target }, err.reason);
          logger.warn({ requestId, action: spec.action, reason: err.reason, userId: me.userId }, 'access denied');
        }
        const safe = fromDatabase(err);
        if (safe instanceof AppError) observe?.({ endpoint, status: safe.status, body: null, error: safe.code });
        throw safe;
      }
    });
  }

  /**
   * For answers that arrive in steps (one JSON object for each line). It holds no database connection while a slow
   * model works. The handler does all checks first, then calls `begin`, which writes the audit entry.
   */
  function stream<P extends Schema | undefined = undefined, B extends Schema | undefined = undefined>(
    path: string, spec: Omit<Spec<P, undefined, B>, 'query' | 'idempotent'>,
    handler: (ctx: { me: Me; params: Out<P>; body: Out<B>; requestId: string; signal: AbortSignal; begin(about: About): Promise<void>; send(event: object): void }) => Promise<unknown>,
  ) {
    const endpoint: Endpoint = { method: 'post', path, spec, streams: true };
    endpoints.push(endpoint);
    router.post(path, async (req: Request, res: Response) => {
      const requestId = res.locals.requestId as string;
      const me = await authenticate(req);
      const left = new AbortController();
      res.on('close', () => { if (!res.writableEnded) left.abort(); });
      try {
        if (spec.roles !== 'any' && !spec.roles.some((r) => me.roles.includes(r))) {
          throw new Denied(403, 'FORBIDDEN', 'Your role does not allow this action', 'role_not_allowed');
        }
        await handler({
          me, requestId, signal: left.signal,
          params: (spec.params && parse(spec.params, req.params)) as Out<P>, body: (spec.body && parse(spec.body, req.body ?? {})) as Out<B>,
          async begin(about) {
            await writeAudit(pool, me, spec.action, 'allowed', requestId, about);
            res.status(200).setHeader('content-type', 'application/x-ndjson; charset=utf-8');
            res.setHeader('cache-control', 'no-store, no-transform'); // must not be collected or compressed on the way
            res.flushHeaders();
          },
          send(event) { observe?.({ endpoint, status: 200, body: event }); if (!left.signal.aborted) res.write(`${JSON.stringify(event)}\n`); },
        });
        res.end();
      } catch (err) {
        if (err instanceof Denied) {
          await writeAudit(pool, me, spec.action, 'denied', requestId, { entityId: z.uuid().safeParse(req.params.id).data, ...err.target }, err.reason);
          logger.warn({ requestId, action: spec.action, reason: err.reason, userId: me.userId }, 'access denied');
        }
        const safe = fromDatabase(err);
        if (!res.headersSent) {
          if (safe instanceof AppError) observe?.({ endpoint, status: safe.status, body: null, error: safe.code });
          throw safe;
        }
        logger.error({ requestId, err }, 'stream failed');
        res.end(`${JSON.stringify({ type: 'error', message: 'Something went wrong. Try again', requestId })}\n`);
      }
    });
  }
  return { router, route, stream, endpoints };
}
export type Route = ReturnType<typeof protectedRoutes>['route'];
export type Stream = ReturnType<typeof protectedRoutes>['stream'];
export const idParam = z.object({ id: z.uuid() });
