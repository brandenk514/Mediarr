/**
 * Release handles for the MCP grab handoff (issue #504): search_releases
 * mints one per returned result and stores the full release snapshot —
 * downloadUrl and guid included — under an unguessable handle, bound to the
 * user who searched. grab_release resolves the handle server-side, so the
 * credential-bearing fields never reach tool output and the stateless
 * endpoint stays stateless: a handle is data resolved per call, not a
 * session.
 *
 * The store is the SessionStore pattern (auth/sessions.ts) — a minimal KV
 * surface so the handoff logic is testable without a live Redis — with the
 * TTL doing the eviction work: an expired handle simply misses, and there
 * is no cleanup job. The design (owner-approved, #504) keeps a handle
 * reusable within its TTL: every grab records its own row.
 */
import { randomBytes } from 'node:crypto';
import type { IndexerRelease } from '@mediarr/shared';
import type { Redis } from 'ioredis';

/** A handle stays grab-able for 30 minutes (owner-approved, #504). */
export const RELEASE_HANDLE_TTL_SECONDS = 1800;

const RELEASE_HANDLE_KEY_PREFIX = 'mcp:release:';

/**
 * Minimal key-value surface the handoff needs, so it can be tested without
 * a live Redis. ioredis satisfies this via createRedisReleaseHandleStore.
 */
export interface ReleaseHandleStore {
  get(handle: string): Promise<string | null>;
  put(handle: string, value: string, ttlSeconds: number): Promise<void>;
}

export function createRedisReleaseHandleStore(redis: Redis): ReleaseHandleStore {
  return {
    get: (handle) => redis.get(`${RELEASE_HANDLE_KEY_PREFIX}${handle}`),
    put: async (handle, value, ttlSeconds) => {
      await redis.set(`${RELEASE_HANDLE_KEY_PREFIX}${handle}`, value, 'EX', ttlSeconds);
    },
  };
}

/**
 * 32 CSPRNG bytes, base64url unpadded — the API tokens' generator shape
 * (minus the display prefix: a handle is not a credential, and it is bound
 * to the user who searched on top of that).
 */
export function newReleaseHandle(): string {
  return randomBytes(32).toString('base64url');
}

export interface ReleaseHandleEntry {
  userId: string;
  release: IndexerRelease;
}

/** Mints a handle for the snapshot, stores it under the TTL; answers the handle. */
export async function putReleaseHandle(
  store: ReleaseHandleStore,
  entry: ReleaseHandleEntry,
): Promise<string> {
  const handle = newReleaseHandle();
  await store.put(handle, JSON.stringify(entry), RELEASE_HANDLE_TTL_SECONDS);
  return handle;
}

/**
 * Resolves a handle back into its snapshot; null when it expired, was never
 * minted, or carries a shape the server would not have written. The caller
 * still checks the user binding — the store cannot know who is asking.
 */
export async function resolveReleaseHandle(
  store: ReleaseHandleStore,
  handle: string,
): Promise<ReleaseHandleEntry | null> {
  const raw = await store.get(handle);
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as ReleaseHandleEntry).userId === 'string' &&
      typeof (parsed as ReleaseHandleEntry).release === 'object' &&
      (parsed as ReleaseHandleEntry).release !== null &&
      typeof ((parsed as ReleaseHandleEntry).release as IndexerRelease).title === 'string' &&
      typeof ((parsed as ReleaseHandleEntry).release as IndexerRelease).downloadUrl === 'string'
    ) {
      return parsed as ReleaseHandleEntry;
    }
    return null;
  } catch {
    return null;
  }
}