import { describe, expect, it } from 'vitest';
import {
  bumpAuthEpoch,
  createSession,
  DEFAULT_AUTH_EPOCH,
  destroySession,
  readAuthEpoch,
  readSession,
  restampSession,
  type SessionData,
  type SessionStore,
} from './sessions.js';

function createFakeStore(): SessionStore & {
  data: Map<string, string>;
  ttls: Map<string, number | undefined>;
} {
  const data = new Map<string, string>();
  const ttls = new Map<string, number | undefined>();
  return {
    data,
    ttls,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value, ttlSeconds) {
      data.set(key, value);
      ttls.set(key, ttlSeconds);
    },
    async del(key) {
      data.delete(key);
    },
  };
}

const BASE_SESSION = {
  userId: 'user-1',
  username: 'admin',
  role: 'admin' as const,
  epoch: DEFAULT_AUTH_EPOCH,
};

describe('sessions', () => {
  it('creates a session that can be read back', async () => {
    const store = createFakeStore();
    const { token, session } = await createSession(store, BASE_SESSION);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(session.createdAt).toBeTruthy();

    const read = await readSession(store, token);
    expect(read).toMatchObject({ userId: 'user-1', username: 'admin', role: 'admin' });
  });

  it('returns null for unknown or destroyed tokens', async () => {
    const store = createFakeStore();
    const { token } = await createSession(store, BASE_SESSION);
    expect(await readSession(store, 'deadbeef')).toBeNull();
    await destroySession(store, token);
    expect(await readSession(store, token)).toBeNull();
  });

  it('returns null for corrupt or epoch-less session data', async () => {
    const store = createFakeStore();
    store.data.set('session:corrupt', '{not json');
    expect(await readSession(store, 'corrupt')).toBeNull();
    store.data.set('session:wrongshape', JSON.stringify({ hello: 'world' }));
    expect(await readSession(store, 'wrongshape')).toBeNull();
    // Pre-epoch sessions (issue #16) must not be accepted.
    store.data.set(
      'session:legacy',
      JSON.stringify({
        userId: BASE_SESSION.userId,
        username: BASE_SESSION.username,
        role: BASE_SESSION.role,
        createdAt: 'now',
      }),
    );
    expect(await readSession(store, 'legacy')).toBeNull();
  });
});

describe('auth epochs', () => {
  it('defaults to DEFAULT_AUTH_EPOCH until bumped', async () => {
    const store = createFakeStore();
    expect(await readAuthEpoch(store, 'user-1')).toBe(DEFAULT_AUTH_EPOCH);
  });

  it('bumpAuthEpoch stores a persistent, changing epoch', async () => {
    const store = createFakeStore();
    const epoch = await bumpAuthEpoch(store, 'user-1');
    expect(epoch).toMatch(/^\d+$/);
    expect(await readAuthEpoch(store, 'user-1')).toBe(epoch);
    // Persistent on purpose: an expiring epoch would revert to the default
    // and invalidate every session after the TTL.
    expect(store.ttls.get('auth-epoch:user-1')).toBeUndefined();
  });

  it('restampSession re-stamps a token under a new epoch', async () => {
    const store = createFakeStore();
    const session: SessionData = { ...BASE_SESSION, createdAt: '2026-12-10T00:00:00Z' };
    const { token } = await createSession(store, session);
    const bumped = '1234567890123';
    await restampSession(store, token, session, bumped);

    const read = await readSession(store, token);
    expect(read).toMatchObject({ userId: 'user-1', epoch: bumped, role: 'admin' });
  });
});