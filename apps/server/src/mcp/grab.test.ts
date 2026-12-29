/**
 * MCP grab-service tests (issue #504): the handle handoff — the rebuilt
 * module grab request, the recorded-row mapping, the user binding, and the
 * expired-handle answer — against fake handle stores and fake grab
 * services. The grab services themselves are #29/#145/#161/#176's tested
 * surface; this file proves the MCP layer feeds them the right request and
 * nothing else.
 */
import { describe, expect, it } from 'vitest';
import type { DownloadGrabRowWithClient } from '../grabs/store.js';
import { GrabError, type GrabService } from '../grabs/service.js';
import { McpGrabError, createMcpGrabService, type McpGrabServiceDeps } from './grab.js';
import { putReleaseHandle, type ReleaseHandleStore } from './release-handle.js';

const USER_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const OTHER_USER_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const SERIES_ID = USER_ID;
const SCOPE_ID = 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f';

const RELEASE = {
  title: 'Severance S01E04 1080p',
  size: 1_234_567,
  seeders: 4,
  leechers: 0,
  downloadUrl: 'https://indexer.example/dl/torrent?file=severance.torrent',
  guid: 'abc-123',
  category: 5040,
};

function fakeStore(): ReleaseHandleStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    async get(handle) {
      return values.get(handle) ?? null;
    },
    async put(handle, value) {
      values.set(handle, value);
    },
  };
}

function grabRow(): DownloadGrabRowWithClient {
  return {
    id: 'grab-1',
    moduleId: 'tv',
    seriesId: SERIES_ID,
    movieId: null,
    albumId: null,
    bookId: null,
    title: RELEASE.title,
    downloadUrl: RELEASE.downloadUrl,
    guid: RELEASE.guid,
    size: RELEASE.size,
    seeders: RELEASE.seeders,
    category: RELEASE.category,
    clientId: 'client-1',
    torrentId: 'abc',
    status: 'sent',
    reason: null,
    rootFolderId: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    clientName: 'Transmission',
  };
}

function fakeGrab(): GrabService & { grabbed: unknown[] } {
  const grabbed: unknown[] = [];
  return {
    grabbed,
    checkClient: async () => {},
    async grab(request) {
      grabbed.push(request);
      return grabRow();
    },
    async listBySeries() {
      return [];
    },
    async listByMovie() {
      return [];
    },
    async listByAlbum() {
      return [];
    },
    async listByBook() {
      return [];
    },
  };
}

/** Builds a service over four recording fakes; the tests read `grabbed`. */
function build(overrides: Partial<McpGrabServiceDeps> = {}) {
  const store = fakeStore();
  const grabs = {
    tv: fakeGrab(),
    movies: fakeGrab(),
    music: fakeGrab(),
    books: fakeGrab(),
  };
  const deps: McpGrabServiceDeps = {
    grabs,
    releaseHandles: store,
    ...overrides,
  };
  return { deps, store, grabs, service: createMcpGrabService(deps) };
}

/** The error a call threw, or null when it did not throw. */
async function caught(error: Promise<unknown>): Promise<unknown> {
  return error.catch((thrown: unknown) => thrown);
}

describe('MCP grab service (issue #504)', () => {
  it('rebuilds the TV grab request from the handle snapshot and maps the row', async () => {
    const { store, grabs, service } = build();
    const handle = await putReleaseHandle(store, { userId: USER_ID, release: RELEASE });

    const outcome = await service.grab('tv', SERIES_ID, handle, USER_ID);

    expect(grabs.tv.grabbed).toEqual([
      {
        title: RELEASE.title,
        downloadUrl: RELEASE.downloadUrl,
        guid: RELEASE.guid,
        size: RELEASE.size,
        seeders: RELEASE.seeders,
        category: RELEASE.category,
        seriesId: SERIES_ID,
      },
    ]);
    expect(outcome).toEqual({
      module: 'tv',
      id: SERIES_ID,
      title: RELEASE.title,
      size: RELEASE.size,
      seeders: RELEASE.seeders,
      category: RELEASE.category,
      clientId: 'client-1',
      clientName: 'Transmission',
      torrentId: 'abc',
      status: 'sent',
      reason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it.each([
    ['movies', 'movieId'],
    ['music', 'albumId'],
    ['books', 'bookId'],
  ] as const)('rebuilds the %s request with its %s scope', async (module, scope) => {
    const { store, grabs, service } = build();
    const handle = await putReleaseHandle(store, { userId: USER_ID, release: RELEASE });

    const outcome = await service.grab(module, SCOPE_ID, handle, USER_ID);

    // Only this module's service is called, with only its own scope id.
    const grabbed = Object.entries(grabs).flatMap(([name, grab]) =>
      grab.grabbed.map((request) => [name, request]),
    );
    expect(grabbed).toEqual([
      [
        module,
        {
          title: RELEASE.title,
          downloadUrl: RELEASE.downloadUrl,
          guid: RELEASE.guid,
          size: RELEASE.size,
          seeders: RELEASE.seeders,
          category: RELEASE.category,
          [scope]: SCOPE_ID,
        },
      ],
    ]);
    expect(outcome.module).toBe(module);
    expect(outcome.id).toBe(SCOPE_ID);
  });

  it('answers release_expired for an unknown handle', async () => {
    const { store, grabs, service } = build();
    await putReleaseHandle(store, { userId: USER_ID, release: RELEASE });

    const error = await caught(service.grab('tv', SERIES_ID, 'never-minted', USER_ID));

    expect(error).toBeInstanceOf(McpGrabError);
    expect((error as McpGrabError).code).toBe('release_expired');
    expect(grabs.tv.grabbed).toHaveLength(0);
  });

  it("answers release_expired for another user's handle", async () => {
    const { store, grabs, service } = build();
    const handle = await putReleaseHandle(store, { userId: USER_ID, release: RELEASE });

    const error = await caught(service.grab('tv', SERIES_ID, handle, OTHER_USER_ID));

    expect(error).toBeInstanceOf(McpGrabError);
    expect((error as McpGrabError).code).toBe('release_expired');
    expect(grabs.tv.grabbed).toHaveLength(0);
  });

  it('answers release_expired for a corrupt snapshot', async () => {
    const { store, service } = build();
    // A value the server would not have written: the user id alone.
    store.values.set('corrupt', JSON.stringify({ userId: USER_ID }));

    const error = await caught(service.grab('tv', SERIES_ID, 'corrupt', USER_ID));

    expect(error).toBeInstanceOf(McpGrabError);
    expect((error as McpGrabError).code).toBe('release_expired');
  });

  it('answers invalid_request for a release the module schema rejects, like the REST route', async () => {
    const { store, grabs, service } = build();
    // Feeds are not bound by the grab request's limits: an indexer can answer
    // a guid link longer than the 500 characters a grab accepts.
    const handle = await putReleaseHandle(store, {
      userId: USER_ID,
      release: { ...RELEASE, guid: `https://indexer.example/details?token=${'a'.repeat(500)}` },
    });

    const error = await caught(service.grab('tv', SERIES_ID, handle, USER_ID));

    expect(error).toBeInstanceOf(GrabError);
    expect((error as GrabError).code).toBe('invalid_request');
    expect(grabs.tv.grabbed).toHaveLength(0);
  });
});
