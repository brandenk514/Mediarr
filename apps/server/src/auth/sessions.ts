import { randomBytes } from 'node:crypto';
import { SESSION_TTL_SECONDS } from '@mediarr/shared';
import type { Redis } from 'ioredis';

export interface SessionData {
  userId: string;
  username: string;
  role: 'admin' | 'user';
  createdAt: string;
}

/**
 * Minimal key-value surface the session helpers need, so they can be tested
 * without a live Redis. ioredis satisfies this via createRedisSessionStore.
 */
export interface SessionStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

const SESSION_KEY_PREFIX = 'session:';

export function createRedisSessionStore(redis: Redis): SessionStore {
  return {
    get: (key) => redis.get(key),
    set: async (key, value, ttlSeconds) => {
      await redis.set(key, value, 'EX', ttlSeconds);
    },
    del: async (key) => {
      await redis.del(key);
    },
  };
}

export function newSessionToken(): string {
  return randomBytes(32).toString('hex');
}

export async function createSession(
  store: SessionStore,
  data: Omit<SessionData, 'createdAt'>,
): Promise<{ token: string; session: SessionData }> {
  const session: SessionData = { ...data, createdAt: new Date().toISOString() };
  const token = newSessionToken();
  await store.set(
    `${SESSION_KEY_PREFIX}${token}`,
    JSON.stringify(session),
    SESSION_TTL_SECONDS,
  );
  return { token, session };
}

export async function readSession(store: SessionStore, token: string): Promise<SessionData | null> {
  const raw = await store.get(`${SESSION_KEY_PREFIX}${token}`);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as SessionData).userId === 'string' &&
      typeof (parsed as SessionData).username === 'string' &&
      ((parsed as SessionData).role === 'admin' || (parsed as SessionData).role === 'user')
    ) {
      return parsed as SessionData;
    }
    return null;
  } catch {
    return null;
  }
}

export async function destroySession(store: SessionStore, token: string): Promise<void> {
  await store.del(`${SESSION_KEY_PREFIX}${token}`);
}