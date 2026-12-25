// Client for the Python AI service. Every caller must work without it.
import type { Logger } from 'pino';
import { z } from 'zod';

export class AiProblem extends Error {
  constructor(readonly code: 'off' | 'unavailable' | 'cancelled' | 'refused') { super(code); }
}
export interface AiClient { call<S extends z.ZodType>(path: string, body: object | null, shape: S, o: { requestId: string; signal?: AbortSignal; timeoutMs?: number }): Promise<z.output<S>> }

export function createAi({ url, key, logger, timeoutMs = 150_000 }: { url?: string; key?: string; logger: Logger; timeoutMs?: number }): AiClient {
  return {
    async call(path, body, shape, { requestId, signal, timeoutMs: limit = timeoutMs }) {
      if (!url || !key) throw new AiProblem('off');
      try {
        const res = await fetch(new URL(path, url), {
          method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(limit), ...(signal ? [signal] : [])]),
          headers: { 'x-ai-key': key, 'x-request-id': requestId, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
        });
        const json: unknown = await res.json();
        if (res.ok) return shape.parse(json); // the answer of our own service is checked too
        logger.warn({ requestId, path, status: res.status, problem: (json as { error?: { code?: string } }).error?.code }, 'AI service refused');
        throw new AiProblem(res.status === 422 ? 'refused' : 'unavailable');
      } catch (err) {
        if (err instanceof AiProblem) throw err;
        if (signal?.aborted) throw new AiProblem('cancelled');
        logger.warn({ requestId, path, err }, 'AI service failed');
        throw new AiProblem('unavailable');
      }
    },
  };
}

const run = z.object({ model: z.string(), prompt: z.string(), tokensIn: z.number().int(), tokensOut: z.number().int(), ms: z.number() });
export const shapes = {
  question: z.object({ decision: z.enum(['ok', 'emergency', 'crisis', 'medical', 'records', 'instructions']), vector: z.array(z.number()).nullable(), embedModel: z.string().nullable(), minScore: z.number().nullable() }),
  answer: z.object({ outcome: z.enum(['answered', 'not_found', 'not_supported']), answer: z.string().max(2000), passages: z.array(z.number().int()), run }),
  summary: z.object({ outcome: z.enum(['answered', 'not_supported']), sentences: z.array(z.object({ text: z.string().max(600), facts: z.array(z.number().int()) })), leftOut: z.number().int(), run }),
  step: z.object({ outcome: z.enum(['call', 'stop', 'refused', 'not_valid']), tool: z.string().max(60).nullable(), args: z.record(z.string(), z.unknown()), reason: z.string().max(40).nullable(), run: run.nullable() }),
  prepare: z.object({ chunks: z.array(z.object({ heading: z.string(), text: z.string(), hash: z.string(), flagged: z.boolean() })) }),
  embed: z.object({ embedModel: z.string(), vectors: z.array(z.array(z.number())) }),
  info: z.object({ ready: z.boolean(), provider: z.string(), chatModel: z.string(), embedModel: z.string(), prompts: z.array(z.object({ task: z.string(), version: z.string(), approved: z.boolean() })) }),
};
