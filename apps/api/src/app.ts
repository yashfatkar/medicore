import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { AppError, databaseDown, isDatabaseDown } from './errors.js';

export type Check = () => Promise<unknown>;
export interface AppDeps {
  logger: Logger;
  /** Dependencies that must answer before the API accepts traffic. */
  checks: Record<string, Check>;
  checkTimeoutMs?: number;
  /** Is told about every finished request, for the monitoring. */
  onRequest?(path: string, status: number, ms: number): void;
  /** Routes served under /api/v1. */
  api?: Router;
}

function withTimeout(work: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: NodeJS.Timeout;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

export function createApp({ logger, checks, checkTimeoutMs = 2000, api, onRequest }: AppDeps) {
  const app = express();
  // This is local HTTP or behind a proxy that ends HTTPS, so the browser must not rewrite addresses by itself.
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));

  app.use((req, res, next) => {
    const given = req.get('x-request-id');
    const id = given && /^[\w-]{8,100}$/.test(given) ? given : randomUUID();
    res.locals.requestId = id;
    res.setHeader('x-request-id', id);
    const start = performance.now();
    res.on('finish', () => {
      // Path only: query strings can contain patient details.
      const ms = performance.now() - start;
      onRequest?.(req.originalUrl.split('?')[0]!, res.statusCode, ms);
      logger.info({ requestId: id, method: req.method, path: req.originalUrl.split('?')[0],
        status: res.statusCode, ms: Math.round(ms) }, 'request');
    });
    next();
  });
  app.use('/api/v1/webhooks', express.raw({ type: () => true, limit: '20kb' })); // signatures need the exact bytes
  app.use(express.json({ limit: '100kb' }), express.raw({ type: 'text/csv', limit: '2mb' }), cookieParser());

  // Is the process alive?
  app.get('/health', (_req, res) => { res.json({ status: 'ok' }); });

  // Can it do useful work?
  app.get('/ready', async (_req, res) => {
    const results = await Promise.all(Object.entries(checks).map(async ([name, check]) => {
      try {
        await withTimeout(check(), checkTimeoutMs);
        return [name, 'up'] as const;
      } catch (err) {
        logger.warn({ check: name, err }, 'readiness check failed');
        return [name, 'down'] as const;
      }
    }));
    const ready = results.every(([, state]) => state === 'up');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', checks: Object.fromEntries(results) });
  });

  if (api) app.use('/api/v1', api);

  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found')));

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    let safe: AppError;
    if (err instanceof AppError) safe = err;
    else if (isDatabaseDown(err)) { logger.error({ requestId: res.locals.requestId, code: (err as { code?: string }).code }, 'database not available'); safe = databaseDown(); }
    else {
      const status = (err as { status?: number } | null)?.status;
      if (status === 413) safe = new AppError(413, 'BODY_TOO_LARGE', 'Request body is too large');
      else if (status && status >= 400 && status < 500) safe = new AppError(status, 'BAD_REQUEST', 'Request could not be read');
      else {
        logger.error({ requestId: res.locals.requestId, err }, 'unhandled error');
        safe = new AppError(500, 'INTERNAL_ERROR', 'Something went wrong');
      }
    }
    res.status(safe.status).json({
      error: { code: safe.code, message: safe.message, details: safe.details, requestId: res.locals.requestId },
    });
  });
  return app;
}
