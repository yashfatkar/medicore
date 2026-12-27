import { createHash, randomBytes } from 'node:crypto';
import { Router, type CookieOptions, type Request } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import type pg from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Me } from './access.js';
import { one, transaction, type Queryable } from './db.js';
import { AppError } from './errors.js';
import { parse } from './http.js';
import { verifyPassword } from './passwords.js';
import type { RateLimiter } from './rate-limit.js';

const ACCESS_SECONDS = 15 * 60;
const SESSION_SECONDS = 12 * 60 * 60; // one long shift
const COOKIE = 'medicore_refresh';
const MAX_LOGIN_TRIES = 10;

export interface AuthDeps { pool: pg.Pool; logger: Logger; limiter: RateLimiter; jwtSecret: string; cookieSecure: boolean;
  /** Lets the demo check in future appointments. Never on in production. */
  allowEarlyCheckIn?: boolean }

const unauthorized = () => new AppError(401, 'UNAUTHENTICATED', 'Please log in');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export const credentials = z.strictObject({ email: z.string().trim().toLowerCase().pipe(z.email()), password: z.string().min(1).max(200) });

export function createAuth({ pool, logger, limiter, jwtSecret, cookieSecure }: AuthDeps) {
  const secret = new TextEncoder().encode(jwtSecret);
  const cookie: CookieOptions = { httpOnly: true, sameSite: 'strict', secure: cookieSecure, path: '/api/v1/auth' };

  const accessToken = (userId: string, sessionId: string) =>
    new SignJWT({ sid: sessionId }).setProtectedHeader({ alg: 'HS256' }).setSubject(userId)
      .setIssuer('medicore').setAudience('medicore-api').setIssuedAt()
      .setExpirationTime(`${ACCESS_SECONDS}s`).sign(secret);

  async function newRefreshToken(db: Queryable, sessionId: string) {
    const token = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO refresh_tokens (token_hash, session_id) VALUES ($1, $2)', [digest(token), sessionId]);
    return token;
  }

  /** Checks the token AND the session, so logout and role changes work at once. */
  async function authenticate(req: Request): Promise<Me> {
    const token = /^Bearer (\S+)$/.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw unauthorized();
    let userId: unknown, sessionId: unknown;
    try {
      const { payload } = await jwtVerify(token, secret, { issuer: 'medicore', audience: 'medicore-api', algorithms: ['HS256'] });
      userId = payload.sub; sessionId = payload.sid;
    } catch { throw unauthorized(); }
    const me = await one(pool, `
      SELECT u.id AS user_id, x.id AS session_id, u.hospital_id, s.id AS staff_id, s.department_id, p.id AS patient_id,
        ARRAY(SELECT r.role::text FROM user_roles r WHERE r.user_id = u.id ORDER BY 1) AS roles
      FROM sessions x JOIN users u ON u.id = x.user_id
        LEFT JOIN staff s ON s.user_id = u.id LEFT JOIN patients p ON p.user_id = u.id
      WHERE x.id = $1 AND u.id = $2 AND x.revoked_at IS NULL AND x.expires_at > now() AND u.is_active`, [sessionId, userId]);
    if (!me) throw unauthorized();
    return me as Me;
  }

  const router = Router();

  router.post('/auth/login', async (req, res) => {
    const { email, password } = parse(credentials, req.body ?? {});
    const key = `login:${email}:${req.ip}`;
    if (await limiter.hit(key, 15 * 60) > MAX_LOGIN_TRIES) {
      res.setHeader('retry-after', '900');
      throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many login attempts. Try again in 15 minutes');
    }
    const user = await one(pool, 'SELECT id, hospital_id, password_hash, is_active FROM users WHERE email = $1', [email]);
    const good = await verifyPassword(password, user?.passwordHash) && user!.isActive;
    const log = (db: Queryable, outcome: string) => db.query(`INSERT INTO audit_logs
        (hospital_id, actor_user_id, action, entity_type, outcome, request_id) VALUES ($1, $2, 'auth.login', 'auth', $3, $4)`,
    [user!.hospitalId, user!.id, outcome, res.locals.requestId]);
    if (!good) {
      if (user) await log(pool, 'failed');
      logger.warn({ requestId: res.locals.requestId }, 'login failed');
      // Same answer for a wrong email, wrong password or disabled account.
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    await limiter.reset(key);
    const { sessionId, refresh } = await transaction(pool, async (db) => {
      const session = await one(db, `INSERT INTO sessions (user_id, expires_at)
        VALUES ($1, now() + make_interval(secs => $2)) RETURNING id`, [user!.id, SESSION_SECONDS]);
      await log(db, 'allowed');
      return { sessionId: session!.id, refresh: await newRefreshToken(db, session!.id) };
    });
    res.cookie(COOKIE, refresh, { ...cookie, maxAge: SESSION_SECONDS * 1000 });
    res.json({ data: { accessToken: await accessToken(user!.id, sessionId), expiresIn: ACCESS_SECONDS } });
  });

  router.post('/auth/refresh', async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (typeof token !== 'string') throw unauthorized();
    const next = await transaction(pool, async (db) => {
      const row = await one(db, `SELECT t.used_at, x.id, x.user_id,
          (x.revoked_at IS NULL AND x.expires_at > now() AND u.is_active) AS live
        FROM refresh_tokens t JOIN sessions x ON x.id = t.session_id JOIN users u ON u.id = x.user_id
        WHERE t.token_hash = $1 FOR UPDATE OF t, x`, [digest(token)]);
      if (!row?.live) return null;
      if (row.usedAt) {
        // Each token works once. A second use means it may be stolen: end the session.
        await db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [row.id]);
        logger.warn({ sessionId: row.id }, 'refresh token reused; session ended');
        return null;
      }
      await db.query('UPDATE refresh_tokens SET used_at = now() WHERE token_hash = $1', [digest(token)]);
      return { refresh: await newRefreshToken(db, row.id), userId: row.userId as string, sessionId: row.id as string };
    });
    if (!next) {
      res.clearCookie(COOKIE, cookie);
      throw unauthorized();
    }
    res.cookie(COOKIE, next.refresh, { ...cookie, maxAge: SESSION_SECONDS * 1000 });
    res.json({ data: { accessToken: await accessToken(next.userId, next.sessionId), expiresIn: ACCESS_SECONDS } });
  });

  return { router, authenticate, clearCookie: (res: import('express').Response) => res.clearCookie(COOKIE, cookie) };
}
