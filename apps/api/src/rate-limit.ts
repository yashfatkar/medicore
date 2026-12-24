export interface RateLimiter {
  /** Counts one attempt and returns the number of attempts in this window. */
  hit(key: string, windowSeconds: number): Promise<number>;
  reset(key: string): Promise<void>;
}

export function memoryLimiter(): RateLimiter {
  const seen = new Map<string, { count: number; until: number }>();
  return {
    async hit(key, windowSeconds) {
      const now = Date.now();
      if (seen.size > 10_000) for (const [k, v] of seen) if (v.until <= now) seen.delete(k);
      const entry = seen.get(key);
      if (!entry || entry.until <= now) {
        seen.set(key, { count: 1, until: now + windowSeconds * 1000 });
        return 1;
      }
      return ++entry.count;
    },
    async reset(key) { seen.delete(key); },
  };
}

interface RedisLike {
  eval(script: string, o: { keys: string[]; arguments: string[] }): Promise<unknown>;
  del(key: string): Promise<unknown>;
}
/** Shared between API copies through Redis. Uses local memory while Redis is down. */
export function redisLimiter(redis: RedisLike): RateLimiter {
  const backup = memoryLimiter();
  const script = `local n = redis.call('INCR', KEYS[1])
    if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
    return n`;
  return {
    async hit(key, seconds) {
      try { return Number(await redis.eval(script, { keys: [`rl:${key}`], arguments: [String(seconds)] })); }
      catch { return backup.hit(key, seconds); }
    },
    async reset(key) {
      await backup.reset(key);
      await redis.del(`rl:${key}`).catch(() => {});
    },
  };
}
