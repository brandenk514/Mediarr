import { describe, expect, it } from 'vitest';
import {
  createSession,
  destroySession,
  readSession,
  type SessionStore,
} from './sessions.js';

function createFakeStore(): SessionStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
  };
}

describe('sessions', () => {
  it('creates a session that can be read back', async () => {
    const store = createFakeStore();
    const { token, session } = await createSession(store, {
      userId: 'user-1',
      username: 'admin',
      role: 'admin',
    });
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(session.createdAt).toBeTruthy();

    const read = await readSession(store, token);
    expect(read).toMatchObject({ userId: 'user-1', username: 'admin', role: 'admin' });
  });

  it('returns null for unknown or destroyed tokens', async () => {
    const store = createFakeStore();
    const { token } = await createSession(store, {
      userId: 'u',
      username: 'admin',
      role: 'admin',
    });
    expect(await readSession(store, 'deadbeef')).toBeNull();
    await destroySession(store, token);
    expect(await readSession(store, token)).toBeNull();
  });

  it('returns null for corrupt session data', async () => {
    const store = createFakeStore();
    store.data.set('session:corrupt', '{not json');
    expect(await readSession(store, 'corrupt')).toBeNull();
    store.data.set('session:wrongshape', JSON.stringify({ hello: 'world' }));
    expect(await readSession(store, 'wrongshape')).toBeNull();
  });
});