/**
 * Setting someone else's password (issue #599), over HTTP against the real
 * createApp: who may, what it ends, the throttle and the logs.
 */
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import bcrypt from 'bcryptjs';
import type { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import { API_PREFIX, SESSION_COOKIE } from '@mediarr/shared';
import type { ModuleContext } from '@mediarr/module-api';
import { createApp, type AppDeps } from './app.js';
import { createSession, DEFAULT_AUTH_EPOCH, type SessionStore } from './auth/sessions.js';
import type { ServerConfig } from './config.js';
import { createImportLock } from './download-import/lock.js';
import { createApiTrafficMetrics } from './lib/api-traffic.js';
import { createModuleRegistry } from './modules/registry.js';
import type { UserRow, UserStore } from './users/store.js';

const MAX_ATTEMPTS = 3;
const ADMIN_ID = '00000000-0000-4000-8000-000000000001';
const SAM_ID = '00000000-0000-4000-8000-000000000002';
const secret = () => randomBytes(12).toString('hex');
const ADMIN_PASSWORD = secret();
const SAM_PASSWORD = secret();
const NEW_PASSWORD = secret();
const WRONG_PASSWORD = secret();
const JOINED = new Date('2026-11-02T00:00:00Z');

let rows: UserRow[];
let signingIn: UserRow | undefined;

vi.mock('./users/store.js', () => ({
  createUserStore: (): Partial<UserStore> => ({
    getById: async (id) => rows.find((row) => row.id === id) ?? null,
    updatePassword: async (id, passwordHash) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (row) row.passwordHash = passwordHash;
      return row ?? null;
    },
  }),
}));

function fakeRedis(): Redis {
  const hashes = new Map<string, Map<string, number>>();
  const counters = new Map<string, { count: number; ttl: number }>();
  return {
    set: async (key: string, value: string, _ex: string, ttl: number) => {
      counters.set(key, { count: Number(value), ttl });
      return 'OK';
    },
    eval: async (script: string, _keys: number, key: string, ttl?: number | string, cap?: number) => {
      if (script.includes("'HINCRBY'")) {
        const hash = hashes.get(key) ?? new Map<string, number>();
        hashes.set(key, hash.set(String(ttl), (hash.get(String(ttl)) ?? 0) + 1));
        return 0;
      }
      if (script.includes("'DECRBY'")) {
        const counter = counters.get(key);
        if (counter) {
          counter.count = Math.max(0, Math.min(counter.count, Number(cap)) - Number(ttl));
        }
        return 0;
      }
      const entry = counters.get(key) ?? { count: 0, ttl: Number(ttl) };
      entry.count += script.includes("'DECR'") ? -1 : 1;
      counters.set(key, entry);
      return entry.count;
    },
    ttl: async (key: string) => counters.get(key)?.ttl ?? -2,
    hgetall: async (key: string) => Object.fromEntries(hashes.get(key) ?? []),
    del: async (key: string) => Number(counters.delete(key) || hashes.delete(key)),
  } as unknown as Redis;
}

let server: Server;
let base: string;
let logs: string;
let adminCookie: string;
let samCookie: string;

beforeEach(async () => {
  rows = [
    {
      id: ADMIN_ID,
      username: 'admin',
      passwordHash: bcrypt.hashSync(ADMIN_PASSWORD, 4),
      role: 'admin',
      createdAt: JOINED,
    },
    {
      id: SAM_ID,
      username: 'Sam',
      passwordHash: bcrypt.hashSync(SAM_PASSWORD, 4),
      role: 'user',
      createdAt: JOINED,
    },
  ];
  signingIn = rows[0];
  logs = '';
  const entries = new Map<string, string>();
  const store: SessionStore = {
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => void entries.set(key, value),
    del: async (key) => void entries.delete(key),
  };
  const app = createApp({
    db: {
      // Sign-in reads the user from here; signingIn says which.
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [signingIn] }) }) }),
    } as unknown as MediarrDb,
    redis: fakeRedis(),
    store,
    config: {
      nodeEnv: 'test',
      artworkDir: '/nonexistent',
      logLevel: 'trace',
      trustProxyHops: 1,
      allowInsecureHttp: false,
      loginRateLimitMax: MAX_ATTEMPTS,
      loginRateLimitWindowSeconds: 900,
      loginLockoutBaseSeconds: 60,
      loginLockoutMaxSeconds: 3600,
    } as ServerConfig,
    logger: pino(
      { level: 'trace' },
      new Writable({
        write(chunk, _encoding, done) {
          logs += String(chunk);
          done();
        },
      }),
    ),
    registry: createModuleRegistry(),
    moduleCtx: {} as ModuleContext,
    metadataProviders: {} as AppDeps['metadataProviders'],
    audiobooksMetadataProvider: {} as AppDeps['audiobooksMetadataProvider'],
    startedAt: 0,
    queues: [],
    apiTraffic: createApiTrafficMetrics(),
    importLock: createImportLock(),
    rootFolderMonitor: {} as AppDeps['rootFolderMonitor'],
    libraryScanTrigger: {} as AppDeps['libraryScanTrigger'],
    libraryMatch: {} as AppDeps['libraryMatch'],
    libraryScanControl: {} as AppDeps['libraryScanControl'],
    startLibraryIdentify: async () => {},
    startArtwork: vi.fn(async () => {}),
    libraryWatcher: {} as AppDeps['libraryWatcher'],
    syncLibraryScanSettings: {} as AppDeps['syncLibraryScanSettings'],
    fsGate: {} as AppDeps['fsGate'],
    conversions: {} as AppDeps['conversions'],
    bookSending: {} as AppDeps['bookSending'],
    wantedGets: {} as AppDeps['wantedGets'],
    backupService: {} as AppDeps['backupService'],
    backupStatus: {} as AppDeps['backupStatus'],
    backupSchedule: {} as AppDeps['backupSchedule'],
    syncBackupSchedule: {} as AppDeps['syncBackupSchedule'],
    enqueueJob: vi.fn(),
    enqueueMetadataRefreshJob: vi.fn(),
  });
  const cookieFor = async (row: UserRow) => {
    const { token } = await createSession(store, {
      userId: row.id,
      username: row.username,
      role: row.role,
      epoch: DEFAULT_AUTH_EPOCH,
    });
    return `${SESSION_COOKIE}=${token}`;
  };
  [adminCookie = '', samCookie = ''] = await Promise.all(rows.map(cookieFor));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PREFIX}`;
});

afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function send(method: string, path: string, cookie: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const setPassword = (cookie: string, id: string, adminPassword: string) =>
  send('PUT', `/users/${id}/password`, cookie, { adminPassword, newPassword: NEW_PASSWORD });
const changeOwn = (cookie: string, currentPassword: string) =>
  send('POST', '/auth/password', cookie, { currentPassword, newPassword: NEW_PASSWORD });

const signIn = (username: string, password: string) => {
  signingIn = rows.find((row) => row.username === username);
  return send('POST', '/auth/login', '', { username, password });
};

describe('PUT /users/:id/password', () => {
  it('sets the password and signs that user out, but not the admin', async () => {
    expect((await setPassword(adminCookie, SAM_ID, ADMIN_PASSWORD)).status).toBe(204);
    expect(await bcrypt.compare(NEW_PASSWORD, rows[1]?.passwordHash ?? '')).toBe(true);
    expect((await send('GET', '/auth/me', samCookie)).status).toBe(401);
    expect((await send('GET', '/auth/me', adminCookie)).status).toBe(200);
  });

  it('answers 403 to anyone who is not an admin', async () => {
    const before = rows[0]?.passwordHash;
    expect((await setPassword(samCookie, ADMIN_ID, SAM_PASSWORD)).status).toBe(403);
    expect(rows[0]?.passwordHash).toBe(before);
    expect((await send('GET', '/users', samCookie)).status).toBe(403);
  });

  it('rejects a new password that is too short, and a malformed id', async () => {
    const short = { adminPassword: ADMIN_PASSWORD, newPassword: 'short' };
    expect((await send('PUT', `/users/${SAM_ID}/password`, adminCookie, short)).status).toBe(400);
    expect((await setPassword(adminCookie, 'sam', ADMIN_PASSWORD)).status).toBe(400);
  });

  it('never throttles changes that succeed', async () => {
    for (let i = 0; i < MAX_ATTEMPTS * 2; i += 1) {
      expect((await setPassword(adminCookie, SAM_ID, ADMIN_PASSWORD)).status).toBe(204);
    }
  });

  it('limits guesses at the admin’s password across both routes', async () => {
    expect((await setPassword(adminCookie, SAM_ID, WRONG_PASSWORD)).status).toBe(401);
    expect((await changeOwn(adminCookie, WRONG_PASSWORD)).status).toBe(401);
    expect((await setPassword(adminCookie, SAM_ID, WRONG_PASSWORD)).status).toBe(401);

    const refused = await setPassword(adminCookie, SAM_ID, ADMIN_PASSWORD);
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({ error: 'rate_limited' });
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await changeOwn(adminCookie, ADMIN_PASSWORD)).status).toBe(429);
    // Someone else at the same address is not affected.
    expect((await changeOwn(samCookie, SAM_PASSWORD)).status).toBe(204);
  });

  it('is not blocked by failed sign-ins, which need no session', async () => {
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) await signIn('admin', WRONG_PASSWORD);
    expect((await signIn('admin', ADMIN_PASSWORD)).status).toBe(429);
    expect((await setPassword(adminCookie, SAM_ID, ADMIN_PASSWORD)).status).toBe(204);
    expect((await changeOwn(adminCookie, ADMIN_PASSWORD)).status).toBe(204);
  });

  it('lets a user in who had locked themselves out', async () => {
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) await signIn('Sam', WRONG_PASSWORD);
    expect((await signIn('Sam', SAM_PASSWORD)).status).toBe(429);
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) await changeOwn(samCookie, WRONG_PASSWORD);
    expect((await changeOwn(samCookie, SAM_PASSWORD)).status).toBe(429);

    // A wrong admin password forgives nothing.
    expect((await setPassword(adminCookie, SAM_ID, WRONG_PASSWORD)).status).toBe(401);
    expect((await signIn('Sam', SAM_PASSWORD)).status).toBe(429);

    expect((await setPassword(adminCookie, SAM_ID, ADMIN_PASSWORD)).status).toBe(204);
    expect((await signIn('Sam', NEW_PASSWORD)).status).toBe(200);
  });

  it('logs who did it, and never a password', async () => {
    await setPassword(adminCookie, SAM_ID, WRONG_PASSWORD);
    await setPassword(adminCookie, SAM_ID, ADMIN_PASSWORD);
    await changeOwn(adminCookie, WRONG_PASSWORD);
    await changeOwn(adminCookie, ADMIN_PASSWORD);
    expect(logs).toContain('Wrong password while setting another user’s password');
    expect(logs).toContain('Admin set another user’s password');
    expect(logs).toContain('Wrong current password while changing a password');
    for (const password of [ADMIN_PASSWORD, WRONG_PASSWORD, NEW_PASSWORD]) {
      expect(logs).not.toContain(password);
    }
  });
});

describe('GET /auth/me', () => {
  it('answers when the user joined, not when they signed in', async () => {
    const { body } = await send('GET', '/auth/me', samCookie);
    expect(body).toEqual({
      user: { id: SAM_ID, username: 'Sam', role: 'user', createdAt: JOINED.toISOString() },
    });
  });

  it('is signed out once the account is gone', async () => {
    rows = [];
    expect((await send('GET', '/auth/me', samCookie)).status).toBe(401);
  });
});
