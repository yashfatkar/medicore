// The switch, the daily budget and the speed limit. Checked before any use of AI.
import type pg from 'pg';
import type { Me } from '../access.js';
import { one, type Row } from '../db.js';
import { AppError } from '../errors.js';
import type { RateLimiter } from '../rate-limit.js';

export function createGate({ pool, limiter, perTenMinutes }: { pool: pg.Pool; limiter: RateLimiter; perTenMinutes: number }) {
  const settings = async (hospitalId: string): Promise<Row> => (await one(pool, `SELECT coalesce(s.enabled, true) AS enabled, coalesce(s.agent_enabled, true) AS agent_enabled,
      s.answer_prompt, s.summary_prompt, s.agent_prompt, coalesce(s.daily_tokens, 200000) AS daily_tokens,
      (SELECT coalesce(sum(tokens_in + tokens_out), 0)::bigint FROM ai_runs r WHERE r.hospital_id = h.id
        AND r.created_at >= (now() AT TIME ZONE h.time_zone)::date::timestamp AT TIME ZONE h.time_zone) AS used_today
    FROM hospitals h LEFT JOIN ai_settings s ON s.hospital_id = h.id WHERE h.id = $1`, [hospitalId]))!;
  const off = () => new AppError(503, 'ASSISTANT_OFF', 'The assistant is switched off. Everything else works as usual');
  return {
    settings,
    async requireAi(me: Me): Promise<Row> {
      const s = await settings(me.hospitalId);
      if (!s.enabled) throw off();
      if (s.usedToday >= s.dailyTokens) throw new AppError(503, 'ASSISTANT_BUDGET', 'The assistant has reached its limit for today. Everything else works as usual');
      if (await limiter.hit(`ai:${me.userId}`, 600) > perTenMinutes) throw new AppError(429, 'TOO_MANY_QUESTIONS', 'You have asked many questions. Try again in a few minutes');
      return s;
    },
    /** Also stops an approval, so switching off stops every action of the helper at once. */
    async requireAgentOn(me: Me) {
      const s = await settings(me.hospitalId);
      if (!s.enabled || !s.agentEnabled) throw new AppError(503, 'HELPER_OFF', 'The appointment helper is switched off. You can use the normal pages');
    },
  };
}
export type Gate = ReturnType<typeof createGate>;
