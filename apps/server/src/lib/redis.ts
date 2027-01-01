import { Redis } from 'ioredis';

/** For background work: a command waits until Redis is back, however long. */
export function createRedisClient(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

/** How long a request waits for one answer from Redis (issue #751). */
const REQUEST_TIMEOUT_MS = 2_000;

/**
 * For requests, where somebody is waiting: a command fails when Redis does not
 * answer in time. It still runs once Redis is back, so that ending a user's
 * sessions is late rather than lost.
 */
export function createRequestRedisClient(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, commandTimeout: timeoutMs });
}

/** Whether a command of the client above got no answer in time. */
export function isRedisTimeout(error: unknown): boolean {
  // ioredis has no class or code for it.
  return error instanceof Error && error.message === 'Command timed out';
}
