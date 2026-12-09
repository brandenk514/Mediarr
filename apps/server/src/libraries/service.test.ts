import { describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import type { MediaServerRow, MediaServerStore } from '../media-servers/store.js';
import { createLibraryService, LibraryServerError } from './service.js';
import type { LibraryRow, LibraryStore } from './store.js';

const LIBRARY_ROW: LibraryRow = {
  id: 'lib-1',
  mediaServerId: 'server-1',
  externalId: '1',
  contentType: 'movie',
  moduleId: 'movies',
  name: 'Movies',
  path: '/data/movies',
  syncState: 'idle',
  lastSyncAt: new Date('2026-12-01T00:00:00Z'),
  lastError: null,
  itemCount: 42,
};

function fakeLibraryStore(library: LibraryRow | null): LibraryStore {
  return {
    listLibraries: vi.fn(async () => (library ? [library] : [])),
    getLibraryById: vi.fn(async (id: string) => (library && library.id === id ? library : null)),
    // The service only lists and looks up; the rest would be a bug to call.
    findLibrary: vi.fn(),
    insertLibrary: vi.fn(),
    updateLibrary: vi.fn(),
    deleteLibrary: vi.fn(),
    getItemCursors: vi.fn(),
    upsertItems: vi.fn(),
    deleteItems: vi.fn(),
  } as unknown as LibraryStore;
}

function fakeMediaServerStore(server: MediaServerRow | null): MediaServerStore {
  return {
    list: vi.fn(),
    getById: vi.fn(async (id: string) => (server && server.id === id ? server : null)),
    insert: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    setHealth: vi.fn(),
  } as unknown as MediaServerStore;
}

const SERVER_ROW: MediaServerRow = {
  id: 'server-1',
  name: 'Plex',
  type: 'plex',
  url: 'http://plex.local:32400',
  credential: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  health: null,
};

function makeService(library: LibraryRow | null, server: MediaServerRow | null) {
  const enqueueJob = vi.fn(async () => 'job-9');
  const service = createLibraryService({
    libraryStore: fakeLibraryStore(library),
    mediaServerStore: fakeMediaServerStore(server),
    enqueueJob,
  });
  return { service, enqueueJob };
}

describe('createLibraryService', () => {
  it('lists libraries as DTOs with ISO timestamps', async () => {
    const { service } = makeService(LIBRARY_ROW, SERVER_ROW);
    await expect(service.list()).resolves.toEqual([
      {
        id: 'lib-1',
        mediaServerId: 'server-1',
        externalId: '1',
        contentType: 'movie',
        moduleId: 'movies',
        name: 'Movies',
        path: '/data/movies',
        syncState: 'idle',
        lastSyncAt: '2026-12-01T00:00:00.000Z',
        lastError: null,
        itemCount: 42,
      },
    ]);
  });

  it('passes null lastSyncAt and null moduleId through', async () => {
    const neverSynced: LibraryRow = {
      ...LIBRARY_ROW,
      id: 'lib-2',
      moduleId: null,
      lastSyncAt: null,
      syncState: 'error',
      lastError: 'unauthorized',
      itemCount: 0,
    };
    const { service } = makeService(neverSynced, SERVER_ROW);
    const [dto] = await service.list();
    expect(dto).toMatchObject({
      moduleId: null,
      lastSyncAt: null,
      syncState: 'error',
      lastError: 'unauthorized',
    });
  });

  it('triggerLibrary queues module.sync with a dedupe jobId', async () => {
    const { service, enqueueJob } = makeService(LIBRARY_ROW, SERVER_ROW);
    await expect(service.triggerLibrary('lib-1')).resolves.toBe('job-9');
    expect(enqueueJob).toHaveBeenCalledWith(
      JOB_NAMES.moduleSync,
      { libraryId: 'lib-1' },
      { jobId: 'module-sync:library:lib-1', removeOnComplete: true, removeOnFail: true },
    );
  });

  it('triggerServer queues module.sync for the whole server', async () => {
    const { service, enqueueJob } = makeService(LIBRARY_ROW, SERVER_ROW);
    await expect(service.triggerServer('server-1')).resolves.toBe('job-9');
    expect(enqueueJob).toHaveBeenCalledWith(
      JOB_NAMES.moduleSync,
      { serverId: 'server-1' },
      { jobId: 'module-sync:server:server-1', removeOnComplete: true, removeOnFail: true },
    );
  });

  it('404s unknown library and server ids', async () => {
    const { service, enqueueJob } = makeService(LIBRARY_ROW, SERVER_ROW);
    await expect(service.triggerLibrary('lib-nope')).rejects.toBeInstanceOf(LibraryServerError);
    await expect(service.triggerLibrary('lib-nope')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    await expect(service.triggerServer('server-nope')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    expect(enqueueJob).not.toHaveBeenCalled();
  });
});