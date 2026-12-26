import { Router } from 'express';
import { mcpRoutes } from './agent/mcp.js';
import { agentRoutes } from './agent/routes.js';
import { createAgent } from './agent/run.js';
import type { AiClient } from './ai/client.js';
import { createGate } from './ai/gate.js';
import { aiRoutes } from './ai/routes.js';
import type { Analytics } from './analytics.js';
import { createAuth, type AuthDeps } from './auth.js';
import { one } from './db.js';
import { opsRoutes } from './ops/routes.js';
import { createOpenApi } from './docs/openapi.js';
import { docsRoutes } from './docs/page.js';
import { ok, protectedRoutes, type ApiDeps } from './http.js';
import { appointmentRoutes } from './modules/appointments.js';
import { billingRoutes } from './modules/billing.js';
import { clinicalRoutes } from './modules/clinical.js';
import { exchangeRoutes } from './modules/exchange.js';
import { peopleRoutes } from './modules/people.js';
import { reportRoutes } from './modules/reports.js';
import { schedulingRoutes } from './modules/scheduling.js';
import type { PartnerSettings } from './partner.js';
import { webhookRoutes } from './webhooks.js';

/** Everything under /api/v1. */
export function createApi(deps: AuthDeps & { analytics: Analytics; partner?: PartnerSettings; webhookSecret?: string; ai: AiClient; aiPerTenMinutes?: number; observe?: ApiDeps['observe']; docs?: boolean }) {
  const auth = createAuth(deps);
  const { router: secured, route, stream, endpoints } = protectedRoutes({ ...deps, authenticate: auth.authenticate });

  route('get', '/auth/me', { action: 'auth.me', roles: 'any' }, async ({ db, me }) => {
    const user = await one(db, `SELECT u.email, h.name AS hospital, h.time_zone FROM users u JOIN hospitals h ON h.id = u.hospital_id
      WHERE u.id = $1`, [me.userId]);
    return ok({ ...user, roles: me.roles, staffId: me.staffId, patientId: me.patientId });
  });
  route('post', '/auth/logout', { action: 'auth.logout', roles: 'any' }, async ({ db, me, res }) => {
    await db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [me.sessionId]);
    auth.clearCookie(res);
    return { status: 204, body: null };
  });
  peopleRoutes(route);
  schedulingRoutes(route);
  appointmentRoutes(route, deps.allowEarlyCheckIn);
  clinicalRoutes(route);
  billingRoutes(route);
  reportRoutes(route, deps.analytics);
  const gate = createGate({ pool: deps.pool, limiter: deps.limiter, perTenMinutes: deps.aiPerTenMinutes ?? 30 }), agent = createAgent(deps);
  aiRoutes(route, stream, { pool: deps.pool, ai: deps.ai, gate });
  agentRoutes(route, stream, { pool: deps.pool, gate, agent });
  opsRoutes(route);
  exchangeRoutes(route, deps.partner, deps.logger);

  const document = () => createOpenApi(endpoints);
  const router = Router()
    .use((_req, res, next) => { res.setHeader('cache-control', 'no-store'); next(); })
    .use(webhookRoutes(deps.pool, deps.logger, deps.webhookSecret)).use(deps.docs === false ? Router() : docsRoutes(document)).use(auth.router)
    .use(mcpRoutes({ ...deps, gate, agent, authenticate: auth.authenticate })).use(secured);
  return Object.assign(router, { endpoints, document });
}
