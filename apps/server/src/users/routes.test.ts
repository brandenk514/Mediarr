/**
 * Route-level regression tests for issue #53 (CodeQL #18): the self-role-change
 * re-stamp guard must be derived from the service-returned row (trusted data),
 * not the request param, and :id must be validated as a UUID before it reaches
 * the service. The real requireAuth/requireAdmin chain runs so the session
 * handling under test matches production wiring.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import bcrypt from 'bcryptjs';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { afterAll, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '@mediarr/shared';
import { requireAdmin, requireAuth } from '../auth/middleware.js';
import { createSession, type SessionData } from '../auth/sessions.js';
import type { ServerConfig } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { RedisTimeoutError } from '../lib/redis.js';
import { createUserService } from './service.js';
import { userRoutes, type UserRouteDeps } from './routes.js';
import type { UserRow, UserStore } from './store.js';

const servers: Server[] = [];
const API_TOKEN = 'an-api-token';

const ADMIN_ID = randomUUID();
const OTHER_ID = randomUUID();

function row(id: string, username: string, role: 'admin' | 'user'): UserRow {
  return {
    id,
    username,
    passwordHash: '$2b$10$notusedbytheseroutes',
    role,
    createdAt: new Date('2026-12-18T00:00:00Z'),
  };
}

/** In-memory UserStore — the store.ts surface without Postgres. */
function fakeUserStore(rows: UserRow[]): UserStore & { rows: UserRow[] } {
  const state = rows.map((candidate) => ({ ...candidate }));
  return {
    rows: state,
    async list() {
      return state.map((candidate) => ({ ...candidate }));
    },
    async getById(id) {
      return state.find((candidate) => candidate.id === id) ?? null;
    },
    async getByUsername(username) {
      return state.find((candidate) => candidate.username === username) ?? null;
    },
    async insert(inserted) {
      const created: UserRow = {
        ...inserted,
        id: randomUUID(),
        createdAt: new Date('2026-12-18T00:00:00Z'),
      };
      state.push(created);
      return { ...created };
    },
    async updatePassword(id, passwordHash) {
      const target = state.find((candidate) => candidate.id === id);
      if (!target) return null;
      target.passwordHash = passwordHash;
      return { ...target };
    },
    async updateRole(id, role) {
      const target = state.find((candidate) => candidate.id === id);
      if (!target) return null;
      target.role = role;
      return { ...target };
    },
    async remove(id) {
      const index = state.findIndex((candidate) => candidate.id === id);
      if (index === -1) return false;
      state.splice(index, 1);
      return true;
    },
  };
}

/** In-memory SessionStore — recorded writes make restamps assertable. */
function fakeSessionStore() {
  const data = new Map<string, string>();
  return {
    data,
    async get(key: string) {
      return data.get(key) ?? null;
    },
    async set(key: string, value: string) {
      data.set(key, value);
    },
    async del(key: string) {
      data.delete(key);
    },
  };
}

async function mount(
  rows: UserRow[],
  throttle: Partial<UserRouteDeps['throttle']> = {},
): Promise<{
  url: string;
  token: string;
  sessionStore: ReturnType<typeof fakeSessionStore>;
  userStore: UserStore & { rows: UserRow[] };
}> {
  const userStore = fakeUserStore(rows);
  const sessionStore = fakeSessionStore();
  const service = createUserService({
    userStore,
    sessionStore,
    signOuts: { addUser: async () => {} },
  });
  // The acting admin signs in normally, so the route runs behind the real
  // cookie → session → epoch chain rather than a hand-stubbed req.session.
  const { token } = await createSession(sessionStore, {
    userId: ADMIN_ID,
    username: 'admin',
    role: 'admin',
    epoch: '0',
  });
  const app = express();
  // Mirrors app.ts: JSON bodies parsed before the routers run.
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    '/api/v1/users',
    // The only API token there is, and it is the admin's.
    requireAuth(sessionStore, async (plaintext) =>
      plaintext === API_TOKEN
        ? { userId: ADMIN_ID, username: 'admin', role: 'admin', epoch: '0', createdAt: '' }
        : null,
    ),
    requireAdmin,
    userRoutes({
      service,
      throttle: {
        allowConfirmation: async () => true,
        recordConfirmation: async () => {},
        clearUser: async () => {},
        ...throttle,
      },
      logger: createLogger({ logLevel: 'fatal' } as ServerConfig),
    }),
  );
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return { url: `http://127.0.0.1:${port}/api/v1/users`, token, sessionStore, userStore };
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

describe('user routes (issue #53 / CodeQL #18)', () => {
  it('re-stamps the acting admin’s own session when they change their own role', async () => {
    // A second admin keeps the demotion past the last-admin guard.
    const { url, token, sessionStore } = await mount([
      row(ADMIN_ID, 'admin', 'admin'),
      row(OTHER_ID, 'second-admin', 'admin'),
    ]);

    const res = await fetch(`${url}/${ADMIN_ID}/role`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
      body: JSON.stringify({ role: 'user' }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ id: ADMIN_ID, role: 'user' });

    // The session behind the caller's cookie carries the new role and the
    // epoch the changeRole bump just wrote.
    const stamped = JSON.parse(
      sessionStore.data.get(`session:${token}`) ?? 'null',
    ) as SessionData;
    expect(stamped.role).toBe('user');
    expect(stamped.epoch).not.toBe('0');
    expect(sessionStore.data.has(`auth-epoch:${ADMIN_ID}`)).toBe(true);
  });

  it('leaves the acting admin’s session untouched when changing another user’s role', async () => {
    const { url, token, sessionStore } = await mount([
      row(ADMIN_ID, 'admin', 'admin'),
      row(OTHER_ID, 'viewer', 'user'),
    ]);
    const stampBefore = sessionStore.data.get(`session:${token}`);

    const res = await fetch(`${url}/${OTHER_ID}/role`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
      body: JSON.stringify({ role: 'admin' }),
    });
    expect(res.status).toBe(200);

    // No re-stamp for someone else's change: the caller's session byte-identical.
    expect(sessionStore.data.get(`session:${token}`)).toBe(stampBefore);
    expect(sessionStore.data.has(`auth-epoch:${ADMIN_ID}`)).toBe(false);
    expect(sessionStore.data.has(`auth-epoch:${OTHER_ID}`)).toBe(true);
  });

  it('rejects malformed ids with 400 invalid_request before the store is touched', async () => {
    const { url, token, sessionStore, userStore } = await mount([
      row(ADMIN_ID, 'admin', 'admin'),
    ]);
    const headers = {
      'content-type': 'application/json',
      cookie: `${SESSION_COOKIE}=${token}`,
    };

    const roleRes = await fetch(`${url}/not-a-uuid/role`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ role: 'user' }),
    });
    expect(roleRes.status).toBe(400);
    await expect(roleRes.json()).resolves.toEqual({ error: 'invalid_request' });

    const deleteRes = await fetch(`${url}/not-a-uuid`, { method: 'DELETE', headers });
    expect(deleteRes.status).toBe(400);
    await expect(deleteRes.json()).resolves.toEqual({ error: 'invalid_request' });

    // Only the login session exists; no rows changed, no epoch bumps.
    expect(sessionStore.data.size).toBe(1);
    expect(sessionStore.data.has(`auth-epoch:${ADMIN_ID}`)).toBe(false);
    expect(userStore.rows).toHaveLength(1);
    expect(userStore.rows[0]?.role).toBe('admin');
  });

  it('deletes another user once the id passes validation', async () => {
    const { url, token, sessionStore } = await mount([
      row(ADMIN_ID, 'admin', 'admin'),
      row(OTHER_ID, 'viewer', 'user'),
    ]);

    const res = await fetch(`${url}/${OTHER_ID}`, {
      method: 'DELETE',
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(res.status).toBe(204);
    expect(sessionStore.data.has(`auth-epoch:${OTHER_ID}`)).toBe(true);
  });

  it('makes no browser session for an API token that changes its own role', async () => {
    const rows = [row(ADMIN_ID, 'admin', 'admin'), row(OTHER_ID, 'second-admin', 'admin')];
    const { url, sessionStore } = await mount(rows);
    const res = await fetch(`${url}/${ADMIN_ID}/role`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${API_TOKEN}`,
        cookie: `${SESSION_COOKIE}=chosen`,
      },
      body: JSON.stringify({ role: 'admin' }),
    });
    expect(res.status).toBe(200);
    expect(sessionStore.data.has('session:chosen')).toBe(false);
  });

  it('says that a password was set when only the counters could not be cleared (#751)', async () => {
    const admin = { ...row(ADMIN_ID, 'admin', 'admin'), passwordHash: bcrypt.hashSync('pass', 4) };
    const { url, token, userStore } = await mount([admin, row(OTHER_ID, 'viewer', 'user')], {
      recordConfirmation: () => Promise.reject(new RedisTimeoutError()),
      clearUser: () => Promise.reject(new RedisTimeoutError()),
    });
    const before = userStore.rows[1]?.passwordHash;

    const res = await fetch(`${url}/${OTHER_ID}/password`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
      body: JSON.stringify({ adminPassword: 'pass', newPassword: 'a-new-strong-password' }),
    });
    expect(res.status).toBe(204);
    expect(userStore.rows[1]?.passwordHash).not.toBe(before);
  });
});
