import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

async function mount(scans: LibraryScanRow[] = [STOPPED]) {
  const trigger = {
    scan: vi.fn(async (id: string) => `job-${id}`),
    scanFolder: vi.fn(async () => 'job'),
    confirmMissing: vi.fn(async () => 'job-confirm'),
  };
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
      },
      trigger,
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
  return { call, trigger };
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
