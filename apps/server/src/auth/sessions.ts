import { randomBytes } from 'node:crypto';
import { SESSION_TTL_SECONDS } from '@mediarr/shared';
import type { Redis } from 'ioredis';

export interface SessionData {
  userId: string;
  username: string;
  role: 'admin' | 'user';
  /**
   * Auth epoch the session was created under (issue #16). requireAuth
   * rejects sessions whose epoch no longer matches the user's current one,
   * so bumping the epoch invalidates signed-in devices en masse.
   */
  epoch: string;
  createdAt: string;
}

/**
 * Minimal key-value surface the session helpers need, so they can be tested
 * without a live Redis. ioredis satisfies this via createRedisSessionStore.
 */
export interface SessionStore {
  get(key: string): Promise<string | null>;
  /** Without ttlSeconds the key is persistent (used for auth epochs). */
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
}

export const SESSION_KEY_PREFIX = 'session:';
const AUTH_EPOCH_KEY_PREFIX = 'auth-epoch:';
export const DEFAULT_AUTH_EPOCH = '0';

export function createRedisSessionStore(redis: Redis): SessionStore {
  return {
    get: (key) => redis.get(key),
    set: async (key, value, ttlSeconds) => {
      if (ttlSeconds === undefined) {
        await redis.set(key, value);
        return;
      }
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

/** Whether it has the form of a token from here; not whether its session exists. */
export function isSessionToken(text: string): boolean {
  return /^[0-9a-f]{64}$/.test(text);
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
      typeof (parsed as SessionData).epoch === 'string' &&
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

/** The user's current auth epoch; DEFAULT_AUTH_EPOCH until it is first bumped. */
export async function readAuthEpoch(store: SessionStore, userId: string): Promise<string> {
  return (await store.get(`${AUTH_EPOCH_KEY_PREFIX}${userId}`)) ?? DEFAULT_AUTH_EPOCH;
}

/**
 * Invalidates every session of a user (issue #16): sessions carry the epoch
 * they were created under and requireAuth rejects stale ones. The value is a
 * millisecond timestamp; two bumps within the same millisecond are harmless
 * for admin-only operations. Returns the new epoch.
 */
export async function bumpAuthEpoch(
  store: SessionStore,
  userId: string,
  epoch = String(Date.now()),
): Promise<string> {
  // Persistent on purpose: an expiring epoch would silently revert to
  // DEFAULT_AUTH_EPOCH and invalidate every session after the TTL.
  await store.set(`${AUTH_EPOCH_KEY_PREFIX}${userId}`, epoch);
  return epoch;
}

/**
 * Re-stamps the session behind a given token with a new epoch (and any
 * changed profile fields), refreshing its TTL — used to keep the acting
 * device signed in across its own password or role change.
 */
export async function restampSession(
  store: SessionStore,
  token: string,
  session: SessionData,
  epoch: string,
): Promise<void> {
  await store.set(
    `${SESSION_KEY_PREFIX}${token}`,
    JSON.stringify({ ...session, epoch }),
    SESSION_TTL_SECONDS,
  );
}