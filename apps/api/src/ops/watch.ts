// Compares the numbers of the last minutes with limits. Opens an alert when a limit is crossed, and closes it when all is well again.
import type pg from 'pg';
import type { Logger } from 'pino';
import { rows, transaction } from '../db.js';
import { checkIntegrity } from './integrity.js';

export interface Limits { errorPercent: number; denied: number; messageMinutes: number; fallbackPercent: number; notFoundPercent: number; slowMs: number; budgetPercent: number; toolFailPercent: number; runaways: number; backupHours: number }
export const LIMITS: Limits = { errorPercent: 5, denied: 20, messageMinutes: 10, fallbackPercent: 30, notFoundPercent: 60, slowMs: 60_000, budgetPercent: 80, toolFailPercent: 50, runaways: 3, backupHours: 26 };
export interface Finding { rule: string; level: 'warning' | 'critical'; hospitalId: string | null; subjectUserId?: string | null; value: number; threshold: number }

/** One query for each rule. A rule needs a minimum of cases, so that one bad request at night wakes nobody up. */
const RULES: Record<string, { level: Finding['level']; limit: keyof Limits; sql: string }> = {
  api_errors: { level: 'critical', limit: 'errorPercent', sql: `SELECT NULL::uuid AS hospital_id, round(100.0 * sum(errors) / sum(requests), 1) AS value FROM request_stats
    WHERE minute > now() - interval '10 minutes' HAVING sum(errors) >= 5 AND 100.0 * sum(errors) / sum(requests) >= $1` },
  denied_access: { level: 'critical', limit: 'denied', sql: `SELECT hospital_id, actor_user_id AS subject_user_id, count(*) AS value FROM audit_logs
    WHERE outcome = 'denied' AND actor_user_id IS NOT NULL AND created_at > now() - interval '10 minutes' GROUP BY 1, 2 HAVING count(*) >= $1` },
  messages_late: { level: 'warning', limit: 'messageMinutes', sql: `SELECT hospital_id, floor(extract(epoch FROM now() - min(created_at)) / 60) AS value FROM messages
    WHERE status IN ('queued', 'sending') GROUP BY 1 HAVING min(created_at) < now() - make_interval(mins => $1::int)` },
  exchange_late: { level: 'warning', limit: 'messageMinutes', sql: `SELECT hospital_id, floor(extract(epoch FROM now() - min(created_at)) / 60) AS value FROM record_exchanges
    WHERE status IN ('queued', 'sending') GROUP BY 1 HAVING min(created_at) < now() - make_interval(mins => $1::int)` },
  ai_fallback: { level: 'warning', limit: 'fallbackPercent', sql: `SELECT hospital_id, round(100.0 * count(*) FILTER (WHERE outcome IN ('sources_only', 'failed')) / count(*), 1) AS value FROM ai_runs
    WHERE created_at > now() - interval '15 minutes' GROUP BY 1 HAVING count(*) >= 5 AND 100.0 * count(*) FILTER (WHERE outcome IN ('sources_only', 'failed')) / count(*) >= $1` },
  ai_finds_nothing: { level: 'warning', limit: 'notFoundPercent', sql: `SELECT hospital_id, round(100.0 * count(*) FILTER (WHERE outcome = 'not_found') / count(*), 1) AS value FROM ai_runs
    WHERE kind = 'answer' AND created_at > now() - interval '1 hour' GROUP BY 1 HAVING count(*) >= 10 AND 100.0 * count(*) FILTER (WHERE outcome = 'not_found') / count(*) >= $1` },
  ai_slow: { level: 'warning', limit: 'slowMs', sql: `SELECT hospital_id, percentile_cont(0.9) WITHIN GROUP (ORDER BY ms) AS value FROM ai_runs
    WHERE created_at > now() - interval '15 minutes' GROUP BY 1 HAVING count(*) >= 5 AND percentile_cont(0.9) WITHIN GROUP (ORDER BY ms) >= $1` },
  ai_cost: { level: 'warning', limit: 'budgetPercent', sql: `SELECT h.id AS hospital_id, round(100.0 * sum(r.tokens_in + r.tokens_out) / coalesce(max(s.daily_tokens), 200000), 1) AS value
    FROM hospitals h JOIN ai_runs r ON r.hospital_id = h.id AND r.created_at >= (now() AT TIME ZONE h.time_zone)::date::timestamp AT TIME ZONE h.time_zone LEFT JOIN ai_settings s ON s.hospital_id = h.id
    GROUP BY h.id HAVING 100.0 * sum(r.tokens_in + r.tokens_out) / coalesce(max(s.daily_tokens), 200000) >= $1` },
  agent_tools_fail: { level: 'warning', limit: 'toolFailPercent', sql: `SELECT r.hospital_id, round(100.0 * count(*) FILTER (WHERE t.outcome <> 'ok') / count(*), 1) AS value FROM agent_steps t JOIN agent_runs r ON r.id = t.run_id
    WHERE t.kind = 'tool' AND t.created_at > now() - interval '15 minutes' GROUP BY 1 HAVING count(*) >= 10 AND 100.0 * count(*) FILTER (WHERE t.outcome <> 'ok') / count(*) >= $1` },
  // Counts from the last change of the settings. So a repaired helper starts at 0, and a helper that is switched on
  // without a repair is stopped again. While it is off, the alert stays open.
  agent_runaway: { level: 'critical', limit: 'runaways', sql: `SELECT r.hospital_id, count(*) AS value FROM agent_runs r LEFT JOIN ai_settings s ON s.hospital_id = r.hospital_id
    WHERE r.reason = 'too_many_steps' AND CASE WHEN coalesce(s.agent_enabled, true) THEN r.finished_at > greatest(now() - interval '15 minutes', s.updated_at)
      ELSE r.finished_at > now() - interval '1 day' AND EXISTS (SELECT 1 FROM alerts a WHERE a.rule = 'agent_runaway' AND a.hospital_id = r.hospital_id AND a.resolved_at IS NULL) END
    GROUP BY 1 HAVING count(*) >= $1` },
  // Only where backups are set up: a computer for development has none.
  backup_old: { level: 'critical', limit: 'backupHours', sql: `SELECT NULL::uuid AS hospital_id, floor(extract(epoch FROM now() - coalesce(max(finished_at) FILTER (WHERE ok AND kind = 'backup'), min(finished_at))) / 3600) AS value FROM backups
    HAVING coalesce(max(finished_at) FILTER (WHERE ok AND kind = 'backup'), min(finished_at)) < now() - make_interval(hours => $1::int)` },
};
export const RULE_NAMES = [...Object.keys(RULES), 'data_problem'];

export async function findProblems(pool: pg.Pool, limits: Limits = LIMITS, withIntegrity = false): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const [rule, r] of Object.entries(RULES)) {
    for (const x of await rows(pool, r.sql, [limits[r.limit]])) out.push({ rule, level: r.level, hospitalId: x.hospitalId, subjectUserId: x.subjectUserId ?? null, value: Number(x.value), threshold: limits[r.limit] });
  }
  if (withIntegrity) {
    const problems = (await checkIntegrity(pool)).reduce((n, c) => n + c.problems, 0);
    if (problems) out.push({ rule: 'data_problem', level: 'critical', hospitalId: null, value: problems, threshold: 1 });
  }
  return out;
}

type Send = (alert: { rule: string; level: string; value: number; threshold: number; action: string | null }) => Promise<unknown>;
export function createWatch(pool: pg.Pool, logger: Logger, { limits = LIMITS, send }: { limits?: Limits; send?: Send } = {}) {
  let lastIntegrity = 0;
  return async function watch(): Promise<number> {
    const full = Date.now() - lastIntegrity > 3_600_000;
    const found = await findProblems(pool, limits, full);
    if (full) lastIntegrity = Date.now();
    const opened: Parameters<Send>[0][] = [];
    await transaction(pool, async (db) => {
      opened.length = 0;
      await db.query('SELECT pg_advisory_xact_lock(7203012)'); // several workers: one at a time
      const seen: string[] = [];
      for (const f of found) {
        const { rows: [a] } = await db.query(`INSERT INTO alerts (rule, hospital_id, subject_user_id, level, value, threshold) VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (rule, coalesce(hospital_id, '00000000-0000-0000-0000-000000000000'), coalesce(subject_user_id, '00000000-0000-0000-0000-000000000000')) WHERE resolved_at IS NULL
          DO UPDATE SET value = excluded.value, last_seen_at = now() RETURNING id, (xmax = 0) AS is_new`, [f.rule, f.hospitalId, f.subjectUserId ?? null, f.level, f.value, f.threshold]);
        seen.push(a.id);
        if (!a.is_new) continue;
        let action: string | null = null;
        if (f.rule === 'agent_runaway') {
          // Containment without waiting for a person. Only the helper stops; booking on the pages goes on.
          await db.query(`INSERT INTO ai_settings (hospital_id, agent_enabled) VALUES ($1, false) ON CONFLICT (hospital_id) DO UPDATE SET agent_enabled = false, updated_at = now()`, [f.hospitalId]);
          await db.query(`INSERT INTO audit_logs (hospital_id, action, entity_type, outcome, reason, metadata) VALUES ($1, 'ai.settings', 'ai', 'allowed', 'automatic', $2)`, [f.hospitalId, { agentEnabled: false, alert: a.id }]);
          action = 'helper_switched_off';
          await db.query('UPDATE alerts SET action = $2 WHERE id = $1', [a.id, action]);
        }
        opened.push({ rule: f.rule, level: f.level, value: f.value, threshold: f.threshold, action });
      }
      // Data problems are looked for only once an hour, so they stay open until the next look.
      const closed = await db.query(`UPDATE alerts SET resolved_at = now() WHERE resolved_at IS NULL AND NOT (id = ANY($1)) AND ($2 OR rule <> 'data_problem') RETURNING rule`, [seen, full]);
      for (const c of closed.rows) logger.info({ alert: c.rule }, 'alert resolved');
      await db.query(`DELETE FROM request_stats WHERE minute < now() - interval '30 days'`);
    });
    for (const a of opened) {
      logger.error({ alert: a.rule, severity: a.level, value: a.value, threshold: a.threshold, action: a.action }, 'ALERT');
      await send?.(a).catch((err) => logger.warn({ err: (err as Error).message }, 'alert could not be sent'));
    }
    return opened.length;
  };
}
/** Sends an alert to a chat or on-call tool. It contains no person and no patient. */
export const sendTo = (url: string): Send => async (a) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `MediCore ${a.level}: ${a.rule} is ${a.value} (limit ${a.threshold})${a.action ? `. Done automatically: ${a.action}` : ''}` }), signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!res.ok) throw new Error(`answer ${res.status}`);
};
