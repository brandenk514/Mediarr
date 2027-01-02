import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express, { type Router } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import type { MediarrDb } from '@mediarr/db';
import { API_PREFIX, SESSION_COOKIE } from '@mediarr/shared';
import type { ModuleContext } from '@mediarr/module-api';
import { createApp, type AppDeps } from './app.js';
import { createSession, DEFAULT_AUTH_EPOCH, type SessionStore } from './auth/sessions.js';
import type { ServerConfig } from './config.js';
import { createImportLock } from './download-import/lock.js';
import { createApiTrafficMetrics } from './lib/api-traffic.js';
import { createLogger } from './lib/logger.js';
import { createModuleRegistry } from './modules/registry.js';

/**
 * Who may call each route, checked against the assembled app: a route is
 * admin-only unless it is listed here. A new route that anyone else can
 * reach fails this file until it is added on purpose.
 */
const PUBLIC = ['GET /health', 'POST /auth/login', 'POST /auth/logout'];
const SIGNED_IN = [
  'GET /auth/me',
  'POST /auth/password',
  'GET /auth/tokens',
  'POST /auth/tokens',
  'DELETE /auth/tokens/:id',
  'GET /modules',
  'GET /modules/visibility',
  'GET /modules/audiobooks/metadata/search',
  'GET /modules/audiobooks/metadata/book/:asin',
  'GET /modules/audiobooks/metadata/book/:asin/chapters',
  'GET /modules/audiobooks/metadata/authors',
  'GET /modules/audiobooks/metadata/authors/:asin',
  'GET /stats/overview',
  'GET /stats/history',
  'GET /stats/:module',
  'GET /home',
  'GET /search',
  'GET /calendar',
  'GET /playback/episodes/:id/next',
  'POST /playback/sessions',
  'POST /playback/sessions/:id/keep-alive',
  'GET /playback/sessions/:id/subtitles/:subtitlesId',
  'GET /discover/preferences',
  'PUT /discover/preferences',
  'PUT /playback/preferences',
  'DELETE /playback/sessions/:id',
  'GET /playback/sessions/:id/stream',
  'GET /playback/sessions/:id/hls/:name',
  'GET /reading/books/:id',
  'PUT /reading/preferences',
  'GET /reading/editions/:id/file',
  'GET /books/ereaders',
  'POST /books/ereaders',
  'PUT /books/ereaders/:id',
  'DELETE /books/ereaders/:id',
  'GET /books/sending/:bookId',
  'POST /books/sending',
  'POST /progress',
  'POST /progress/played',
  'POST /progress/reset',
  'POST /progress/not-interested',
  'POST /progress/undo/:undoId',
  'GET /progress/continue',
  'GET /progress/lookup',
  'GET /progress/series/:id',
  'GET /progress/:type/:id',
  'GET /progress/:type/:id/bookmarks',
  'POST /progress/bookmarks',
  'PATCH /progress/bookmarks/:id',
  'DELETE /progress/bookmarks/:id',
  'GET /progress/sessions',
  'DELETE /progress/sessions/:id',
  'GET /requests',
  'POST /requests',
  'DELETE /requests/:id',
  'GET /watchlist',
  'GET /watchlist/ids',
  'POST /watchlist/undo/:undoId',
  'PUT /watchlist/:module/:tmdbId',
  'DELETE /watchlist/:module/:tmdbId',
  'GET /artwork/:kind/:titleId/:type',
  'GET /modules/sample/things',
];

const CONFIG = {
  nodeEnv: 'test',
  artworkDir: '/nonexistent',
  logLevel: 'fatal',
  trustProxyHops: 1,
  allowInsecureHttp: false,
  loginRateLimitMax: 1000,
  loginRateLimitWindowSeconds: 900,
  loginLockoutBaseSeconds: 60,
  loginLockoutMaxSeconds: 3600,
} as ServerConfig;

interface MountedRouter {
  stack: { route?: { path: string; methods: Record<string, boolean> } }[];
}

let server: Server;
let base: string;
let userCookie: string;
const routes: string[] = [];

function addRoutes(prefix: string, router: MountedRouter) {
  for (const { route } of router.stack) {
    if (route === undefined) continue;
    for (const method of Object.keys(route.methods)) {
      const path = `${prefix}${route.path === '/' ? '' : route.path}`;
      routes.push(`${method.toUpperCase()} ${path.replace(API_PREFIX, '')}`);
    }
  }
}

beforeAll(async () => {
  const entries = new Map<string, string>();
  const store: SessionStore = {
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => void entries.set(key, value),
    del: async (key) => void entries.delete(key),
  };
  const registry = createModuleRegistry();
  registry.register({
    descriptor: { id: 'sample' },
    createRouter: () => express.Router().get('/things', (_req, res) => void res.json({})),
  } as unknown as Parameters<typeof registry.register>[0]);

  const use = vi.spyOn(express.application, 'use');
  const app = createApp({
    db: {} as MediarrDb,
    redis: {} as Redis,
    store,
    config: CONFIG,
    logger: createLogger(CONFIG),
    registry,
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
  for (const [path, ...handlers] of use.mock.calls as unknown[][]) {
    for (const handler of handlers) {
      if (typeof path === 'string' && typeof handler === 'function' && 'stack' in handler) {
        addRoutes(path, handler as unknown as MountedRouter);
      }
    }
  }
  use.mockRestore();
  addRoutes('', app.router as Router as unknown as MountedRouter);

  const { token } = await createSession(store, {
    userId: 'u1',
    username: 'viewer',
    role: 'user',
    epoch: DEFAULT_AUTH_EPOCH,
  });
  userCookie = `${SESSION_COOKIE}=${token}`;
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PREFIX}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function status(route: string, headers: Record<string, string> = {}): Promise<number> {
  const [method = '', path = ''] = route.split(' ');
  const url = base + path.replace(/:\w+/g, '00000000-0000-4000-8000-000000000001');
  const res = await fetch(url, { method, headers });
  await res.arrayBuffer();
  return res.status;
}

describe('route access', () => {
  it('finds the routes of every area', () => {
    expect(routes.length).toBeGreaterThan(100);
    for (const route of [...PUBLIC, ...SIGNED_IN]) {
      expect(routes).toContain(route);
    }
    // The admin-only system stats (#266) must be enumerated — a route
    // missing from this list is silently skipped by the 403 sweep below.
    expect(routes).toContain('GET /stats/system');
  });

  it('turns signed-out callers away from everything but the public routes', async () => {
    const open: string[] = [];
    for (const route of routes.filter((r) => !PUBLIC.includes(r))) {
      if ((await status(route)) !== 401) open.push(route);
    }
    expect(open).toEqual([]);
    // Not a router, so it isn't among the routes found above.
    expect(await status('POST /mcp')).toBe(401);
  });

  it('turns signed-in users away from everything that is admin-only', async () => {
    const open: string[] = [];
    for (const route of routes.filter((r) => !PUBLIC.includes(r) && !SIGNED_IN.includes(r))) {
      if ((await status(route, { cookie: userCookie })) !== 403) open.push(route);
    }
    expect(open).toEqual([]);
  });
});
