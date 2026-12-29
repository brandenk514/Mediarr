/**
 * Regression tests for issue #53 review finding A1: the login response must
 * not separate unknown usernames from wrong passwords, so the unknown-user
 * branch runs the same bcrypt comparison a wrong password would. The
 * comparison is spied on — timing assertions would be flaky.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { SessionData, SessionStore } from './sessions.js';

const { compare } = vi.hoisted(() => ({
  compare: vi.fn(async (_password: string, _hash: string) => false),
}));

vi.mock('bcryptjs', () => ({
  default: {
    compare,
  },
}));

const { loginUser } = await import('./service.js');

/** Minimal drizzle-chain stand-in: select().from().where().limit() → rows. */
function fakeDb(rows: Array<Record<string, unknown>>): MediarrDb {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    }),
  } as unknown as MediarrDb;
}

/** Answers each read with the next of these; the last one repeats. */
function changingDb(...reads: Array<Array<Record<string, unknown>>>): MediarrDb {
  const next = async () => (reads.length > 1 ? reads.shift() : reads[0]);
  return {
    select: () => ({ from: () => ({ where: () => ({ limit: next }) }) }),
  } as unknown as MediarrDb;
}

/** In-memory SessionStore — the sessions.ts interface without Redis. */
function fakeSessionStore(): SessionStore & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => {
      entries.set(key, value);
    },
    del: async (key) => {
      entries.delete(key);
    },
  };
}

function userRow(): {
  id: string;
  username: string;
  passwordHash: string;
  role: 'admin';
  createdAt: Date;
} {
  return {
    id: 'user-1',
    username: 'admin',
    passwordHash: '$2b$10$realhashonlyforshapecheckxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    role: 'admin',
    createdAt: new Date('2026-12-18T00:00:00Z'),
  };
}

describe('loginUser timing equalizer (issue #53 finding A1)', () => {
  beforeEach(() => {
    compare.mockClear();
  });

  it('runs the bcrypt comparison against the fixed dummy hash for unknown users', async () => {
    const store = fakeSessionStore();

    const result = await loginUser(fakeDb([]), store, 'nobody', 'some-password');

    expect(result).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith('some-password', expect.stringMatching(/^\$2b\$10\$/));
    expect(store.entries.size).toBe(0);
  });

  it('compares the stored hash — not the dummy — for a known user with a wrong password', async () => {
    const row = userRow();

    const result = await loginUser(fakeDb([row]), fakeSessionStore(), 'admin', 'wrong-password');

    expect(result).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith('wrong-password', row.passwordHash);
  });

  it('creates the session on a correct password', async () => {
    const row = userRow();
    compare.mockResolvedValueOnce(true);
    const store = fakeSessionStore();

    const result = await loginUser(fakeDb([row]), store, 'admin', 'right-password');

    expect(result).not.toBeNull();
    expect(result?.user).toEqual({
      id: 'user-1',
      username: 'admin',
      role: 'admin',
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    expect(result?.token).toMatch(/^[0-9a-f]{64}$/);
    const session = JSON.parse(store.entries.get(`session:${result?.token}`) ?? 'null') as SessionData;
    expect(session).toMatchObject({
      userId: 'user-1',
      username: 'admin',
      role: 'admin',
      epoch: '0',
    });
  });
});

describe('loginUser while the account changes', () => {
  const changedDuringCompare = (store: SessionStore) =>
    compare.mockImplementationOnce(async () => {
      await store.set('auth-epoch:user-1', '1766966400000');
      return true;
    });

  it('refuses the old password when it was replaced during the comparison', async () => {
    const store = fakeSessionStore();
    changedDuringCompare(store);
    const db = changingDb([userRow()], [{ ...userRow(), passwordHash: 'replaced' }]);

    expect(await loginUser(db, store, 'admin', 'old-password')).toBeNull();
    expect([...store.entries.keys()]).toEqual(['auth-epoch:user-1']);
  });

  it('refuses a user who was deleted during the comparison', async () => {
    const store = fakeSessionStore();
    changedDuringCompare(store);
    expect(await loginUser(changingDb([userRow()], []), store, 'admin', 'password')).toBeNull();
    expect([...store.entries.keys()]).toEqual(['auth-epoch:user-1']);
  });

  it('gives the session the role from after the comparison', async () => {
    const store = fakeSessionStore();
    changedDuringCompare(store);
    const db = changingDb([userRow()], [{ ...userRow(), role: 'user' }]);

    const result = await loginUser(db, store, 'admin', 'password');
    expect(result?.user.role).toBe('user');
    const session = JSON.parse(store.entries.get(`session:${result?.token}`) ?? 'null') as SessionData;
    expect(session).toMatchObject({ role: 'user', epoch: '1766966400000' });
  });
});
