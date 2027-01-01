import { Redis } from 'ioredis';

/** A command waits until Redis is back, however long: background work needs that. */
export function createRedisClient(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

/** How long a request waits for one answer from Redis (issue #751). */
const REQUEST_TIMEOUT_MS = 2_000;

/** Redis did not answer a request in time. */
export class RedisTimeoutError extends Error {
  constructor() {
    super('Redis did not answer in time');
    this.name = 'RedisTimeoutError';
  }
}

async function inTime<T>(answer: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RedisTimeoutError()), timeoutMs);
  });
  try {
    return await Promise.race([answer, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The same client for requests, where somebody is waiting: a command fails with
 * a `RedisTimeoutError` when Redis does not answer in time. It still runs once
 * Redis is back, in its turn, so that ending a user's sessions is late rather
 * than lost.
 *
 * Not with `commandTimeout` of ioredis: that also counts for what it sends to
 * connect again, and when that takes too long, it drops every waiting command.
 */
export function createRequestRedis(redis: Redis, timeoutMs = REQUEST_TIMEOUT_MS): Redis {
  return new Proxy(redis, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args);
        return result instanceof Promise ? inTime(result, timeoutMs) : result;
      };
    },
  });
}

/**
 * For what follows a change that is already stored: saying that it failed would
 * be wrong, so a Redis that does not answer is only reported to `onTimeout`.
 * When that fails, so does this.
 */
export async function evenWithoutRedis(
  step: Promise<unknown>,
  onTimeout: () => void | Promise<void>,
): Promise<void> {
  try {
    await step;
  } catch (error) {
    if (!(error instanceof RedisTimeoutError)) throw error;
    await onTimeout();
  }
}
