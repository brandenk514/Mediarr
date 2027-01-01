import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionData, SessionStore } from '../auth/sessions.js';
import { DEFAULT_AUTH_EPOCH } from '../auth/sessions.js';
import { createUserService, UserError } from './service.js';
import { RedisTimeoutError } from '../lib/redis.js';
import type { UserRow, UserStore } from './store.js';

const OLD_PASSWORD = 'correct-old-password';
// Low cost is fine for fixtures: the service only ever *compares* against
// these hashes, and bcrypt verifies across costs.
const OLD_HASH = bcrypt.hashSync(OLD_PASSWORD, 4);

function createFakeUserStore(initial: UserRow[] = []): UserStore & { rows: UserRow[] } {
  const rows = initial.map((row) => ({ ...row }));
  let nextId = 100;
  return {
    rows,
    async list() {
      return rows.map((row) => ({ ...row }));
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async getByUsername(username) {
      return rows.find((row) => row.username === username) ?? null;
    },
    async insert(row) {
      const created: UserRow = {
        id: `user-${nextId++}`,
        username: row.username,
        passwordHash: row.passwordHash,
        role: row.role,
        createdAt: new Date('2026-12-10T00:00:00Z'),
      };
      rows.push(created);
      return { ...created };
    },
    async updatePassword(id, passwordHash) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      row.passwordHash = passwordHash;
      return { ...row };
    },
    async updateRole(id, role) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      row.role = role;
      return { ...row };
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return false;
      rows.splice(index, 1);
      return true;
    },
  };
}

function createFakeSessionStore(): SessionStore & {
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

function userRow(id: string, username: string, role: 'admin' | 'user'): UserRow {
  return {
    id,
    username,
    passwordHash: OLD_HASH,
    role,
    createdAt: new Date('2026-12-10T00:00:00Z'),
  };
}

async function expectError(promise: Promise<unknown>, status: number, code: string) {
  let caught: unknown;
  await promise.then(
    () => {
      caught = null;
    },
    (error: unknown) => {
      caught = error;
    },
  );
  expect(caught).toBeInstanceOf(UserError);
  const userError = caught as UserError;
  expect(userError.status).toBe(status);
  expect(userError.code).toBe(code);
}

const signOuts = { addUser: vi.fn(async (_userId: string, _epoch: string) => undefined) };
beforeEach(() => void signOuts.addUser.mockClear());

describe('createUserService', () => {
  it('lists users as DTOs without hashes', async () => {
    const service = createUserService({
      signOuts,
      userStore: createFakeUserStore([userRow('user-1', 'admin', 'admin')]),
      sessionStore: createFakeSessionStore(),
    });
    const users = await service.list();
    expect(users).toEqual([
      {
        id: 'user-1',
        username: 'admin',
        role: 'admin',
        createdAt: '2026-12-10T00:00:00.000Z',
      },
    ]);
  });

  it('creates users with a hashed password', async () => {
    const userStore = createFakeUserStore();
    const service = createUserService({ userStore, sessionStore: createFakeSessionStore(), signOuts });
    const created = await service.create({ username: 'viewer', password: 'a-strong-password', role: 'user' });
    expect(created).toMatchObject({ username: 'viewer', role: 'user' });
    const stored = userStore.rows.find((row) => row.username === 'viewer');
    expect(stored?.passwordHash).not.toBe('a-strong-password');
    expect(await bcrypt.compare('a-strong-password', stored?.passwordHash ?? '')).toBe(true);
  });

  it('rejects duplicate usernames with 409 username_conflict', async () => {
    const service = createUserService({
      signOuts,
      userStore: createFakeUserStore([userRow('user-1', 'admin', 'admin')]),
      sessionStore: createFakeSessionStore(),
    });
    await expectError(
      service.create({ username: 'admin', password: 'another-password', role: 'user' }),
      409,
      'username_conflict',
    );
  });

  it('changes roles and bumps the epoch so sessions refresh', async () => {
    const userStore = createFakeUserStore([
      userRow('user-1', 'admin', 'admin'),
      userRow('user-2', 'viewer', 'user'),
    ]);
    const sessionStore = createFakeSessionStore();
    const service = createUserService({ userStore, sessionStore, signOuts });

    const updated = await service.changeRole('user-2', { role: 'admin' });
    expect(updated).toMatchObject({ id: 'user-2', role: 'admin' });
    expect(sessionStore.data.get('auth-epoch:user-2')).toMatch(/^\d+$/);
    // Epoch keys are persistent — an expiring epoch would log everyone out.
    expect(sessionStore.ttls.get('auth-epoch:user-2')).toBeUndefined();
  });

  it('refuses to demote or delete the last admin', async () => {
    const service = createUserService({
      signOuts,
      userStore: createFakeUserStore([
        userRow('user-1', 'admin', 'admin'),
        userRow('user-2', 'viewer', 'user'),
      ]),
      sessionStore: createFakeSessionStore(),
    });
    await expectError(service.changeRole('user-1', { role: 'user' }), 409, 'last_admin');
    await expectError(service.remove('user-1', 'user-2'), 409, 'last_admin');
  });

  it('deletes non-self users and invalidates their sessions', async () => {
    const userStore = createFakeUserStore([
      userRow('user-1', 'admin', 'admin'),
      userRow('user-2', 'viewer', 'user'),
    ]);
    const sessionStore = createFakeSessionStore();
    const service = createUserService({ userStore, sessionStore, signOuts });

    await service.remove('user-2', 'user-1');
    expect(userStore.rows.some((row) => row.id === 'user-2')).toBe(false);
    expect(sessionStore.data.get('auth-epoch:user-2')).toMatch(/^\d+$/);
  });

  it('guards self-delete and unknown ids', async () => {
    const service = createUserService({
      signOuts,
      userStore: createFakeUserStore([
        userRow('user-1', 'admin', 'admin'),
        userRow('user-2', 'other-admin', 'admin'),
      ]),
      sessionStore: createFakeSessionStore(),
    });
    await expectError(service.remove('user-1', 'user-1'), 400, 'cannot_delete_self');
    await expectError(service.remove('user-9', 'user-1'), 404, 'not_found');
    await expectError(service.changeRole('user-9', { role: 'user' }), 404, 'not_found');
  });

  describe('setPassword', () => {
    const request = { adminPassword: OLD_PASSWORD, newPassword: 'a-new-strong-password' };

    function seeded() {
      const userStore = createFakeUserStore([
        userRow('user-1', 'admin', 'admin'),
        { ...userRow('user-2', 'viewer', 'user'), passwordHash: 'untouched' },
      ]);
      const sessionStore = createFakeSessionStore();
      return { userStore, sessionStore, service: createUserService({ userStore, sessionStore, signOuts }) };
    }

    it('stores the new password and ends that user’s sessions only', async () => {
      const { userStore, sessionStore, service } = seeded();
      await service.setPassword('user-2', 'user-1', request);
      expect(await bcrypt.compare(request.newPassword, userStore.rows[1]?.passwordHash ?? '')).toBe(
        true,
      );
      expect(userStore.rows[0]?.passwordHash).toBe(OLD_HASH);
      expect([...sessionStore.data.keys()]).toEqual(['auth-epoch:user-2']);
    });

    it('changes nothing without the admin’s own password', async () => {
      const { userStore, sessionStore, service } = seeded();
      await expectError(
        service.setPassword('user-2', 'user-1', { ...request, adminPassword: 'wrong' }),
        401,
        'invalid_credentials',
      );
      await expectError(service.setPassword('user-2', 'user-9', request), 401, 'invalid_credentials');
      expect(userStore.rows[1]?.passwordHash).toBe('untouched');
      expect(sessionStore.data.size).toBe(0);
    });

    it('refuses the admin’s own account and unknown users', async () => {
      const { service } = seeded();
      await expectError(
        service.setPassword('user-1', 'user-1', request),
        400,
        'cannot_set_own_password',
      );
      await expectError(service.setPassword('user-9', 'user-1', request), 404, 'not_found');
    });
  });

  describe('changeOwnPassword', () => {
    const session: SessionData = {
      userId: 'user-1',
      username: 'admin',
      role: 'admin',
      epoch: DEFAULT_AUTH_EPOCH,
      createdAt: '2026-12-10T00:00:00Z',
    };

    function seeded() {
      const userStore = createFakeUserStore([userRow('user-1', 'admin', 'admin')]);
      const sessionStore = createFakeSessionStore();
      sessionStore.data.set(
        'session:token-1',
        JSON.stringify({ ...session, epoch: DEFAULT_AUTH_EPOCH }),
      );
      const service = createUserService({ userStore, sessionStore, signOuts });
      return { userStore, sessionStore, service };
    }

    it('rejects a wrong current password without changing anything', async () => {
      const { userStore, sessionStore, service } = seeded();
      await expectError(
        service.changeOwnPassword('user-1', 'token-1', session, {
          currentPassword: 'wrong-password',
          newPassword: 'a-new-strong-password',
        }),
        401,
        'invalid_credentials',
      );
      expect(userStore.rows[0]?.passwordHash).toBe(OLD_HASH);
      expect(sessionStore.data.has('auth-epoch:user-1')).toBe(false);
    });

    it('re-hashes, bumps the epoch and re-stamps the current session', async () => {
      const { userStore, sessionStore, service } = seeded();
      await service.changeOwnPassword('user-1', 'token-1', session, {
        currentPassword: OLD_PASSWORD,
        newPassword: 'a-new-strong-password',
      });

      const stored = userStore.rows[0];
      expect(stored?.passwordHash).not.toBe(OLD_HASH);
      expect(await bcrypt.compare('a-new-strong-password', stored?.passwordHash ?? '')).toBe(true);

      const epoch = sessionStore.data.get('auth-epoch:user-1');
      expect(epoch).toMatch(/^\d+$/);
      // The caller's own session survives, re-stamped under the new epoch.
      const restamped = JSON.parse(sessionStore.data.get('session:token-1') ?? '{}');
      expect(restamped).toMatchObject({ userId: 'user-1', epoch });
      // ...and the re-stamp refreshes the session TTL like a fresh login.
      expect(sessionStore.ttls.get('session:token-1')).toBeGreaterThan(0);
    });
  });

  // Each write arrives once Redis is back, but its caller hears of a timeout (#751).
  describe('while Redis does not answer', () => {
    const acting: SessionData = {
      userId: 'user-1',
      username: 'admin',
      role: 'admin',
      epoch: DEFAULT_AUTH_EPOCH,
      createdAt: '2026-12-10T00:00:00Z',
    };

    function seeded() {
      const userStore = createFakeUserStore([
        userRow('user-1', 'admin', 'admin'),
        userRow('user-2', 'second-admin', 'admin'),
      ]);
      const sessionStore = createFakeSessionStore();
      const write = sessionStore.set;
      const late: (() => Promise<void>)[] = [];
      sessionStore.set = async (...args) => {
        late.push(() => write(...args));
        throw new RedisTimeoutError();
      };
      const logger = { warn: vi.fn() };
      const service = createUserService({ userStore, sessionStore, signOuts, logger });
      const comeBack = async () => {
        for (const run of late) await run();
      };
      return { userStore, sessionStore, service, logger, comeBack };
    }

    it('changes the own password and keeps this device signed in', async () => {
      const { userStore, sessionStore, service, logger, comeBack } = seeded();
      await service.changeOwnPassword('user-1', 'token-1', acting, {
        currentPassword: OLD_PASSWORD,
        newPassword: 'a-new-strong-password',
      });
      expect(userStore.rows[0]?.passwordHash).not.toBe(OLD_HASH);
      expect(logger.warn).toHaveBeenCalledOnce();

      await comeBack();
      const epoch = sessionStore.data.get('auth-epoch:user-1');
      expect(epoch).toMatch(/^\d+$/);
      // For a restart before Redis is back, which loses what waits for it.
      expect(signOuts.addUser.mock.calls).toEqual([['user-1', epoch]]);
      expect(JSON.parse(sessionStore.data.get('session:token-1') ?? '{}')).toMatchObject({ epoch });
    });

    it('changes the own role and keeps this device signed in with it', async () => {
      const { sessionStore, service, comeBack } = seeded();
      await service.changeRole('user-1', { role: 'user' }, { token: 'token-1', session: acting });
      await comeBack();
      expect(JSON.parse(sessionStore.data.get('session:token-1') ?? '{}')).toMatchObject({
        role: 'user',
        epoch: sessionStore.data.get('auth-epoch:user-1'),
      });
    });

    it('deletes a user, whose sessions end later', async () => {
      const { userStore, sessionStore, service, comeBack } = seeded();
      await service.remove('user-2', 'user-1');
      expect(userStore.rows).toHaveLength(1);
      await comeBack();
      expect([...sessionStore.data.keys()]).toEqual(['auth-epoch:user-2']);
    });

    it('does not claim a sign-out that could not be kept either', async () => {
      const { service } = seeded();
      signOuts.addUser.mockRejectedValueOnce(new Error('no database'));
      await expect(service.remove('user-2', 'user-1')).rejects.toThrow('no database');
    });

    it('still reports any other failure', async () => {
      const { sessionStore, service } = seeded();
      sessionStore.set = async () => Promise.reject(new Error('READONLY'));
      await expect(service.remove('user-2', 'user-1')).rejects.toThrow('READONLY');
    });
  });
});