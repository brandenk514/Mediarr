import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUDIOBOOK_SETTINGS, type AudiobookSettings } from '@mediarr/shared';
import type { RootFolderRow } from '../root-folders/store.js';
import { audiobookScanRoutes } from './routes.js';
import type { AudiobookScanStore } from './store.js';

const AT = new Date('2026-12-31T10:00:00Z');
const AUDIOBOOKS = '11111111-1111-4111-8111-111111111111';
const AUDIOBOOKS_2 = '22222222-2222-4222-8222-222222222222';
const TV = '33333333-3333-4333-8333-333333333333';
const BOOK = '44444444-4444-4444-8444-444444444444';

const FOLDERS: RootFolderRow[] = [
  { id: AUDIOBOOKS, moduleId: 'audiobooks', path: '/media/audiobooks', createdAt: AT },
  { id: AUDIOBOOKS_2, moduleId: 'audiobooks', path: '/media/audiobooks2', createdAt: AT },
  { id: TV, moduleId: 'tv', path: '/media/tv', createdAt: AT },
];

let server: Server | undefined;
afterEach(() => {
  server?.close();
});

async function mount(
  folders: RootFolderRow[] = FOLDERS,
  stored?: AudiobookSettings,
  target?: { rootFolderId: string; folder: string } | null,
) {
  const trigger = {
    scan: vi.fn(async (id: string) => `job-${id}`),
    scanFolder: vi.fn(async (_id: string, folder: string) => `job-${folder}`),
  };
  const settingsStore = {
    get: vi.fn(async () => stored ?? DEFAULT_AUDIOBOOK_SETTINGS),
    set: vi.fn(async (_settings: AudiobookSettings) => {}),
  };
  const scanStore: Pick<AudiobookScanStore, 'rescanTarget'> = {
    rescanTarget: vi.fn(async () => target ?? null),
  };
  const app = express();
  app.use(express.json());
  app.use(
    audiobookScanRoutes({
      rootFolderStore: { list: async () => folders },
      libraryScanTrigger: trigger,
      settings: settingsStore,
      store: scanStore,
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
  return { call, trigger, settingsStore, scanStore };
}

describe('audiobook scan routes (#404)', () => {
  it('starts every audiobook root folder, and only those', async () => {
    const { call, trigger } = await mount();
    expect(await call('POST', '/scan', {})).toEqual({
      status: 202,
      body: {
        jobs: [
          { rootFolderId: AUDIOBOOKS, jobId: `job-${AUDIOBOOKS}` },
          { rootFolderId: AUDIOBOOKS_2, jobId: `job-${AUDIOBOOKS_2}` },
        ],
      },
    });
    expect(trigger.scan.mock.calls).toEqual([[AUDIOBOOKS], [AUDIOBOOKS_2]]);
  });

  it('starts one root folder by id', async () => {
    const { call, trigger } = await mount();
    expect(await call('POST', '/scan', { rootFolderId: AUDIOBOOKS_2 })).toEqual({
      status: 202,
      body: { jobs: [{ rootFolderId: AUDIOBOOKS_2, jobId: `job-${AUDIOBOOKS_2}` }] },
    });
    expect(trigger.scan.mock.calls).toEqual([[AUDIOBOOKS_2]]);
  });

  it('refuses unknown folders and requests', async () => {
    const { call, trigger } = await mount(FOLDERS.filter(({ moduleId }) => moduleId === 'tv'));
    expect(await call('POST', '/scan', {})).toEqual({
      status: 404,
      body: { error: 'no_root_folder' },
    });
    expect(await call('POST', '/scan', { rootFolderId: AUDIOBOOKS })).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
    for (const body of [{ rootFolderId: 'x' }, { moduleId: 'audiobooks' }, { extra: 1 }]) {
      expect(await call('POST', '/scan', body)).toEqual({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(trigger.scan).not.toHaveBeenCalled();
  });

  it('rescans one book through the folder it sits in', async () => {
    const { call, trigger } = await mount(FOLDERS, undefined, {
      rootFolderId: AUDIOBOOKS,
      folder: 'Author/Book',
    });
    expect(await call('POST', `/${BOOK}/rescan`)).toEqual({
      status: 202,
      body: { jobs: [{ rootFolderId: AUDIOBOOKS, jobId: 'job-Author/Book' }] },
    });
    expect(trigger.scanFolder).toHaveBeenCalledWith(AUDIOBOOKS, 'Author/Book');
    expect(trigger.scan).not.toHaveBeenCalled();
  });

  it('rescans a loose file book as its whole root folder', async () => {
    const { call, trigger } = await mount(FOLDERS, undefined, {
      rootFolderId: AUDIOBOOKS,
      folder: '',
    });
    expect((await call('POST', `/${BOOK}/rescan`)).status).toBe(202);
    expect(trigger.scan).toHaveBeenCalledWith(AUDIOBOOKS);
    expect(trigger.scanFolder).not.toHaveBeenCalled();
  });

  it('refuses an unknown book or a malformed id', async () => {
    const { call, trigger } = await mount();
    expect(await call('POST', `/${BOOK}/rescan`)).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
    expect(await call('POST', '/not-a-uuid/rescan')).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(trigger.scan).not.toHaveBeenCalled();
    expect(trigger.scanFolder).not.toHaveBeenCalled();
  });
});

describe('audiobook settings routes (#404)', () => {
  it('answers the effective settings', async () => {
    const { call } = await mount();
    expect(await call('GET', '/settings')).toEqual({
      status: 200,
      body: DEFAULT_AUDIOBOOK_SETTINGS,
    });
  });

  it('stores a partial edit merged over the stored settings', async () => {
    const stored: AudiobookSettings = { ...DEFAULT_AUDIOBOOK_SETTINGS, subtitleFromFolder: true };
    const { call, settingsStore } = await mount(FOLDERS, stored);
    expect(await call('PUT', '/settings', { subtitleFromFolder: false })).toEqual({
      status: 200,
      body: { ...DEFAULT_AUDIOBOOK_SETTINGS, subtitleFromFolder: false },
    });
    expect(settingsStore.set).toHaveBeenCalledWith({
      ...DEFAULT_AUDIOBOOK_SETTINGS,
      subtitleFromFolder: false,
    });
    // An omitted field keeps the stored value.
    expect(await call('PUT', '/settings', {})).toEqual({ status: 200, body: stored });
    for (const playedFromPercent of [95, null]) {
      expect(await call('PUT', '/settings', { playedFromPercent })).toMatchObject({
        ...{ status: 200, body: { playedFromPercent } },
      });
    }
    await call('PUT', '/settings', {});
    expect(settingsStore.set).toHaveBeenLastCalledWith(stored);
  });

  it('refuses an invalid edit and writes nothing', async () => {
    const { call, settingsStore } = await mount();
    expect(await call('PUT', '/settings', { subtitleFromFolder: 'yes' })).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(settingsStore.set).not.toHaveBeenCalled();
  });
});