import type pg from 'pg';
import { one, rows } from '../db.js';
import { ok, type Route } from '../http.js';

export function opsRoutes(route: Route) {
  // An administrator sees the own hospital and problems of the whole system, never those of another hospital.
  route('get', '/ops/status', { action: 'ops.status', roles: ['administrator'] }, async ({ db, me }) => {
    const h = [me.hospitalId], get = async (sql: string, values: unknown[] = h) => (await one(db as pg.PoolClient, sql, values))!;
    const alerts = await rows(db, `SELECT a.id, a.rule, a.level, a.value, a.threshold, a.action, a.opened_at, a.last_seen_at, a.resolved_at, a.hospital_id IS NULL AS whole_system, u.email AS person
      FROM alerts a LEFT JOIN users u ON u.id = a.subject_user_id WHERE (a.hospital_id = $1 OR a.hospital_id IS NULL) AND (a.resolved_at IS NULL OR a.opened_at > now() - interval '7 days')
      ORDER BY a.resolved_at IS NULL DESC, a.opened_at DESC LIMIT 50`, h);
    return ok({
      alerts,
      requests: await rows(db, `SELECT area, sum(requests)::int AS requests, sum(errors)::int AS errors, round(sum(total_ms) / sum(requests))::int AS average_ms, max(slowest_ms) AS slowest_ms
        FROM request_stats WHERE minute > now() - interval '1 hour' GROUP BY area ORDER BY sum(requests) DESC, area`),
      queues: await rows(db, `SELECT 'messages' AS name, count(*)::int AS waiting, min(created_at) AS oldest FROM messages WHERE hospital_id = $1 AND status IN ('queued', 'sending')
        UNION ALL SELECT 'exchanges', count(*)::int, min(created_at) FROM record_exchanges WHERE hospital_id = $1 AND status IN ('queued', 'sending')
        UNION ALL SELECT 'approvals', count(*)::int, min(created_at) FROM agent_runs WHERE hospital_id = $1 AND status = 'waiting_approval'`, h),
      ai: await get(`SELECT count(*)::int AS uses, count(*) FILTER (WHERE outcome = 'sources_only')::int AS fallbacks, count(*) FILTER (WHERE outcome = 'failed')::int AS failed, count(*) FILTER (WHERE outcome = 'not_found')::int AS found_nothing,
          round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms))::int AS median_ms, round(percentile_cont(0.9) WITHIN GROUP (ORDER BY ms))::int AS p90_ms, coalesce(sum(tokens_in + tokens_out), 0)::int AS tokens
        FROM ai_runs WHERE hospital_id = $1 AND created_at > now() - interval '24 hours'`),
      tools: await rows(db, `SELECT s.name, count(*)::int AS used, count(*) FILTER (WHERE s.outcome <> 'ok')::int AS failed FROM agent_steps s JOIN agent_runs r ON r.id = s.run_id
        WHERE r.hospital_id = $1 AND s.kind = 'tool' AND s.created_at > now() - interval '24 hours' GROUP BY s.name ORDER BY s.name`, h),
      backups: await get(`SELECT max(finished_at) FILTER (WHERE ok AND kind = 'backup') AS last_backup, max(finished_at) FILTER (WHERE ok AND kind = 'restore_check') AS last_restore_check FROM backups`, []),
    });
  });
}
