import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIBRARY_SCAN_SETTINGS, type LibraryScanSettings } from '@mediarr/shared';
import type { RootFolderRow } from '../root-folders/store.js';
import { libraryScanRoutes } from './routes.js';
import type { LibraryScanRow } from './store.js';

const TV = '11111111-1111-4111-8111-111111111111';
const TV_2 = '22222222-2222-4222-8222-222222222222';
const MUSIC = '33333333-3333-4333-8333-333333333333';
const AT = new Date('2026-12-27T10:00:00Z');

const FOLDERS: RootFolderRow[] = [
  { id: TV, moduleId: 'tv', path: '/media/tv', createdAt: AT },
  { id: TV_2, moduleId: 'tv', path: '/media/tv2', createdAt: AT },
  { id: MUSIC, moduleId: 'music', path: '/media/music', createdAt: AT },
];
const STOPPED: LibraryScanRow = {
  rootFolderId: TV, status: 'stopped', reason: 'many_missing', startedAt: AT, finishedAt: AT,
  completedAt: null, files: 5, added: 0, changed: 0, moved: 0, restored: 0, missing: 40, unreadable: 0,
};

let server: Server | undefined;
afterEach(() => {
  server?.close();
});

async function mount(scans: LibraryScanRow[] = [STOPPED], stored?: LibraryScanSettings) {
  const trigger = {
    scan: vi.fn(async (id: string) => `job-${id}`),
    scanFolder: vi.fn(async () => 'job'),
    confirmMissing: vi.fn(async () => 'job-confirm'),
  };
  const settingsStore = {
    getSettings: vi.fn(async () => stored ?? DEFAULT_LIBRARY_SCAN_SETTINGS),
    setSettings: vi.fn(async () => {}),
  };
  const control = {
    running: () => ({ rootFolderId: MUSIC, progress: { checked: 25, total: 41 } }),
    waiting: async () => new Set([TV_2]),
    stop: vi.fn(async (id: string) => id === MUSIC),
  };
  const syncSettings = vi.fn(async (_settings: LibraryScanSettings) => {});
  const app = express();
  app.use(express.json());
  app.use(
    libraryScanRoutes({
      rootFolderStore: {
        list: async () => FOLDERS,
        getById: async (id) => FOLDERS.find((folder) => folder.id === id) ?? null,
      },
      store: {
        scans: async (id) => scans.filter((scan) => id === undefined || scan.rootFolderId === id),
        fileCounts: async () =>
          new Map([[TV, { identified: 27, unidentified: 14, ignored: 0, new: 0 }]]),
      },
      trigger,
      control,
      settings: settingsStore,
      syncSettings,
    }),
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  return { call, trigger, control, settingsStore, syncSettings };
}

describe('library scan routes', () => {
  it('answers the state of every root folder, scanned or not, without paths', async () => {
    const { call } = await mount();
    const { body } = await call('GET', '/');
    expect(body).toMatchObject({
      scans: [
        { rootFolderId: TV, status: 'stopped', reason: 'many_missing', counts: { missing: 40 } },
        { rootFolderId: TV_2, status: null, startedAt: null, counts: { files: 0 } },
        { rootFolderId: MUSIC, moduleId: 'music' },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('/media');
  });

  it('says what is running and waiting, and what is known about the files (#645)', async () => {
    const { call } = await mount();
    const { body } = await call('GET', '/');
    const none = { identified: 0, unidentified: 0, ignored: 0, new: 0 };
    expect((body as { scans: unknown[] }).scans).toMatchObject([
      { waiting: false, progress: null, files: { identified: 27, unidentified: 14 } },
      { waiting: true, progress: null, files: none },
      { waiting: false, progress: { checked: 25, total: 41 }, files: none },
    ]);
  });

  it('does not call a scan running that was cut off (#645)', async () => {
    const running = { ...STOPPED, status: 'running' as const, reason: null, missing: 0 };
    const { call } = await mount([running, { ...running, rootFolderId: MUSIC }]);
    const { body } = await call('GET', '/');
    expect((body as { scans: unknown[] }).scans).toMatchObject([
      { status: 'stopped', reason: 'internal_error', progress: null },
      { status: null },
      { status: 'running', reason: null, progress: { checked: 25, total: 41 } },
    ]);
  });

  it('knows a scan that starts while the rows are read (#645)', async () => {
    const running = { ...STOPPED, status: 'running' as const, reason: null };
    const { call, control } = await mount([running]);
    const progress = { checked: 1, total: 2 };
    vi.spyOn(control, 'running')
      .mockReturnValueOnce(null as never)
      .mockReturnValueOnce({ rootFolderId: TV, progress });
    const { body } = await call('GET', '/');
    expect((body as { scans: unknown[] }).scans[0]).toMatchObject({ status: 'running', progress });
  });

  it('stops a scan, and says when there is none (#645)', async () => {
    const { call, control } = await mount();
    expect((await call('POST', `/${MUSIC}/stop`)).status).toBe(202);
    expect(control.stop).toHaveBeenCalledWith(MUSIC);
    expect(await call('POST', `/${TV}/stop`)).toEqual({
      status: 409, body: { error: 'not_running' },
    });
    expect((await call('POST', '/x/stop')).status).toBe(400);
  });

  it('starts scans for one root folder or for a module', async () => {
    const { call, trigger } = await mount();
    expect(await call('POST', '/', { rootFolderId: MUSIC })).toEqual({
      status: 202, body: { jobs: [{ rootFolderId: MUSIC, jobId: `job-${MUSIC}` }] },
    });
    await call('POST', '/', { moduleId: 'tv' });
    expect(trigger.scan.mock.calls).toEqual([[MUSIC], [TV], [TV_2]]);
  });

  it('refuses unknown folders and requests', async () => {
    const { call, trigger } = await mount();
    const unknown = '44444444-4444-4444-8444-444444444444';
    expect((await call('POST', '/', { rootFolderId: unknown })).status).toBe(404);
    expect(await call('POST', '/', { moduleId: 'books' })).toEqual({
      status: 404, body: { error: 'no_root_folder' },
    });
    for (const body of [{}, { rootFolderId: 'x' }, { moduleId: 'tv', rootFolderId: TV }]) {
      expect((await call('POST', '/', body)).status).toBe(400);
    }
    expect((await call('POST', '/x/confirm-missing')).status).toBe(400);
    expect((await call('POST', `/${unknown}/confirm-missing`)).status).toBe(404);
    expect(trigger.scan).not.toHaveBeenCalled();
  });

  it('confirms as many missing files as the last scan reported, and only then', async () => {
    const { call, trigger } = await mount();
    expect((await call('POST', `/${TV}/confirm-missing`)).status).toBe(202);
    expect(trigger.confirmMissing).toHaveBeenCalledWith(TV, 40);
    expect(await call('POST', `/${MUSIC}/confirm-missing`)).toEqual({
      status: 409, body: { error: 'nothing_to_confirm' },
    });
  });
});

describe('library scan settings routes (#647)', () => {
  it('answers the effective settings', async () => {
    const { call } = await mount();
    expect(await call('GET', '/settings')).toEqual({
      status: 200,
      body: DEFAULT_LIBRARY_SCAN_SETTINGS,
    });
  });

  it('stores a partial edit merged over the stored settings, then re-applies it', async () => {
    const stored: LibraryScanSettings = {
      schedule: { enabled: true, frequency: 'daily', time: '04:00', dayOfWeek: 0 },
      watch: { enabled: true },
    };
    const { call, settingsStore, syncSettings } = await mount(undefined, stored);
    const merged: LibraryScanSettings = {
      schedule: { enabled: false, frequency: 'daily', time: '04:00', dayOfWeek: 0 },
      watch: { enabled: true },
    };
    expect(await call('PUT', '/settings', { schedule: { enabled: false } })).toEqual({
      status: 200,
      body: merged,
    });
    expect(settingsStore.setSettings).toHaveBeenCalledWith(merged);
    expect(syncSettings).toHaveBeenCalledWith(merged);
    // The row is stored BEFORE the scheduler and the watcher are re-applied:
    // the settings are the source of truth, so a Redis failure behind a 500
    // leaves the new settings to be reconciled at the next boot, not lost.
    expect(settingsStore.setSettings.mock.invocationCallOrder[0]!).toBeLessThan(
      syncSettings.mock.invocationCallOrder[0]!,
    );
  });

  it('an empty edit keeps the stored settings', async () => {
    const stored: LibraryScanSettings = {
      schedule: { enabled: false, frequency: 'weekly', time: '03:15', dayOfWeek: 2 },
      watch: { enabled: false },
    };
    const { call, syncSettings } = await mount(undefined, stored);
    expect(await call('PUT', '/settings', {})).toEqual({ status: 200, body: stored });
    expect(syncSettings).toHaveBeenCalledWith(stored);
  });

  it('refuses an invalid edit and writes nothing', async () => {
    const { call, settingsStore, syncSettings } = await mount();
    for (const body of [
      { schedule: { time: '99:99' } },
      { schedule: { frequency: 'hourly' } },
      { schedule: { dayOfWeek: 7 } },
      { schedule: 'yes' },
      { watch: { enabled: 'yes' } },
    ]) {
      expect(await call('PUT', '/settings', body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(settingsStore.setSettings).not.toHaveBeenCalled();
    expect(syncSettings).not.toHaveBeenCalled();
  });
});
