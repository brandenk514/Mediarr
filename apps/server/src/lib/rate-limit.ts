import type { Redis } from 'ioredis';

/**
 * Minimal counter surface so rate limiting is testable without Redis.
 * ioredis satisfies this via createRedisRateLimitStore.
 */
export interface RateLimitStore {
  increment(key: string, windowSeconds: number): Promise<number>;
}

export function createRedisRateLimitStore(redis: Redis): RateLimitStore {
  return {
    async increment(key, windowSeconds) {
      const count = await redis.incr(key);
      if (count === 1) {
        await redis.expire(key, windowSeconds);
      }
      return count;
    },
  };
}

export interface RateLimitOptions {
  max: number;
  windowSeconds: number;
}

/**
 * Fixed-window counter check. Every key is incremented (so attempts keep
 * counting even while blocked) and the request is allowed only if all keys
 * are still under the limit.
 */
export async function checkRateLimit(
  store: RateLimitStore,
  keys: string[],
  options: RateLimitOptions,
): Promise<boolean> {
  for (const key of keys) {
    const count = await store.increment(key, options.windowSeconds);
    if (count > options.max) return false;
  }
  return true;
}