/**
 * Release-handle store tests (issue #504): the handle shape, the mint and
 * resolve round-trip with its TTL, the defensive parse, and the Redis
 * factory's key namespacing and TTL usage. The same fake-seam discipline
 * the session and login-throttle store tests use.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import {
  RELEASE_HANDLE_TTL_SECONDS,
  createRedisReleaseHandleStore,
  newReleaseHandle,
  putReleaseHandle,
  resolveReleaseHandle,
  type ReleaseHandleEntry,
  type ReleaseHandleStore,
} from './release-handle.js';

const RELEASE = {
  title: 'Severance S01E04 1080p',
  size: 1_234_567,
  seeders: 4,
  leechers: 0,
  downloadUrl: 'https://indexer.example/dl/torrent?file=severance.torrent&apikey=fixture-secret',
  guid: 'abc-123',
  category: 5040,
};

function fakeStore(): ReleaseHandleStore & {
  values: Map<string, string>;
  ttls: Map<string, number>;
} {
  const values = new Map<string, string>();
  const ttls = new Map<string, number>();
  return {
    values,
    ttls,
    async get(handle) {
      return values.get(handle) ?? null;
    },
    async put(handle, value, ttlSeconds) {
      values.set(handle, value);
      ttls.set(handle, ttlSeconds);
    },
  };
}

describe('release handles (issue #504)', () => {
  it('mints 43-char unpadded base64url handles that never repeat', () => {
    const handles = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const handle = newReleaseHandle();
      expect(handle).toMatch(/^[A-Za-z0-9_-]{43}$/);
      handles.add(handle);
    }
    expect(handles.size).toBe(200);
  });

  it('round-trips a snapshot through mint and resolve, under the 30-minute TTL', async () => {
    const store = fakeStore();
    const entry: ReleaseHandleEntry = { userId: 'user-1', release: RELEASE };
    const handle = await putReleaseHandle(store, entry);

    expect(store.ttls.get(handle)).toBe(RELEASE_HANDLE_TTL_SECONDS);
    expect(RELEASE_HANDLE_TTL_SECONDS).toBe(1800);
    await expect(resolveReleaseHandle(store, handle)).resolves.toEqual(entry);
  });

  it('answers null for a handle that was never minted', async () => {
    const store = fakeStore();
    await expect(resolveReleaseHandle(store, newReleaseHandle())).resolves.toBeNull();
  });

  it('answers null for values the server would not have written', async () => {
    const store = fakeStore();
    store.values.set('not-json', 'not json');
    store.values.set('no-user', JSON.stringify({ release: RELEASE }));
    store.values.set('no-release', JSON.stringify({ userId: 'user-1' }));
    store.values.set('no-title', JSON.stringify({ userId: 'user-1', release: { guid: null } }));

    await expect(resolveReleaseHandle(store, 'not-json')).resolves.toBeNull();
    await expect(resolveReleaseHandle(store, 'no-user')).resolves.toBeNull();
    await expect(resolveReleaseHandle(store, 'no-release')).resolves.toBeNull();
    await expect(resolveReleaseHandle(store, 'no-title')).resolves.toBeNull();
  });

  it('the Redis store namespaces keys and passes the TTL through', async () => {
    const set = vi.fn(async () => 'OK' as const);
    const get = vi.fn(async () => null);
    const store = createRedisReleaseHandleStore({ set, get } as unknown as Redis);

    await store.put('handle-1', 'value-1', RELEASE_HANDLE_TTL_SECONDS);
    expect(set).toHaveBeenCalledWith('mcp:release:handle-1', 'value-1', 'EX', 1800);

    await store.get('handle-1');
    expect(get).toHaveBeenCalledWith('mcp:release:handle-1');
  });
});