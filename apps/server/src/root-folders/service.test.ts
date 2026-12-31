import { describe, expect, it, vi } from 'vitest';
import type { RootFolderModule, RootFolderState } from '@mediarr/shared';
import {
  createRootFolderService,
  normalizeRootFolderPath,
  RootFolderError,
  rootFolderPathsOverlap,
} from './service.js';
import type { RootFolderMonitor } from './monitor.js';
import type { RootFolderRow, RootFolderStore } from './store.js';

/** In-memory stand-in so conflict logic is testable without a live Postgres. */
function createFakeStore(initial: RootFolderRow[] = []): RootFolderStore {
  const rows = [...initial];
  let nextId = 1;
  return {
    async list() {
      return [...rows];
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async insert(row) {
      const created: RootFolderRow = {
        id: `rf-${nextId++}`,
        moduleId: row.moduleId,
        path: row.path,
        createdAt: new Date('2026-12-10T00:00:00Z'),
      };
      rows.push(created);
      return created;
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      if (patch.moduleId !== undefined) row.moduleId = patch.moduleId;
      if (patch.path !== undefined) row.path = patch.path;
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

function row(id: string, moduleId: RootFolderModule, path: string): RootFolderRow {
  return { id, moduleId, path, createdAt: new Date('2026-12-10T00:00:00Z') };
}

const CHECKED_AT = new Date('2026-12-27T00:00:00Z');

/** Finds every folder in the same state, and remembers what it was asked. */
function monitorFinding(state: RootFolderState) {
  const checked: string[] = [];
  const monitor: Pick<RootFolderMonitor, 'check' | 'status'> = {
    status: () => ({ state, checkedAt: CHECKED_AT }),
    check: async (path) => {
      checked.push(path);
      return { state, checkedAt: CHECKED_AT };
    },
  };
  return { monitor, checked };
}

const acceptAll = monitorFinding('writable').monitor;

async function expectError(promise: Promise<unknown>, status: number, code: string) {
  // Resolving instead of rejecting must fail the test, not pass silently.
  let caught: unknown;
  await promise.then(
    () => {
      caught = null;
    },
    (error: unknown) => {
      caught = error;
    },
  );
  expect(caught).toBeInstanceOf(RootFolderError);
  const folderError = caught as RootFolderError;
  expect(folderError.status).toBe(status);
  expect(folderError.code).toBe(code);
}

describe('normalizeRootFolderPath', () => {
  it('accepts and normalizes absolute paths', () => {
    expect(normalizeRootFolderPath('/media/tv')).toBe('/media/tv');
    expect(normalizeRootFolderPath('/media/tv/')).toBe('/media/tv');
    expect(normalizeRootFolderPath('/media//tv///')).toBe('/media/tv');
    expect(normalizeRootFolderPath('  /media/tv  ')).toBe('/media/tv');
    expect(normalizeRootFolderPath('/media tv & films')).toBe('/media tv & films');
  });

  it('rejects relative, root, traversal and control-character paths', () => {
    for (const raw of [
      'media/tv',
      '/',
      '',
      '   ',
      '/media/../etc',
      '/media/./tv',
      '/media/\u0000tv',
      // Interior control characters survive trim(); a trailing newline would
      // not — trim runs first, so it is normalized away instead.
      '/media/\ntv',
    ]) {
      expect(() => normalizeRootFolderPath(raw)).toThrow(RootFolderError);
      try {
        normalizeRootFolderPath(raw);
      } catch (error) {
        expect((error as RootFolderError).code).toBe('invalid_path');
        expect((error as RootFolderError).status).toBe(400);
      }
    }
  });
});

describe('rootFolderPathsOverlap', () => {
  it('detects equality and segment-boundary ancestry', () => {
    expect(rootFolderPathsOverlap('/media/tv', '/media/tv')).toBe(true);
    expect(rootFolderPathsOverlap('/media/tv', '/media/tv/shows')).toBe(true);
    expect(rootFolderPathsOverlap('/media/tv/shows', '/media/tv')).toBe(true);
  });

  it('does not treat sibling prefixes as overlaps', () => {
    expect(rootFolderPathsOverlap('/media/tv', '/media/tv-hd')).toBe(false);
    expect(rootFolderPathsOverlap('/media/tv', '/media/movies')).toBe(false);
    expect(rootFolderPathsOverlap('/data', '/data2/x')).toBe(false);
  });
});

describe('createRootFolderService', () => {
  it('lists rows as DTOs with ISO timestamps', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: acceptAll,
    });
    expect(await service.list()).toEqual([
      { id: 'rf-1', moduleId: 'tv', path: '/media/tv', createdAt: '2026-12-10T00:00:00.000Z', state: 'writable', checkedAt: '2026-12-27T00:00:00.000Z' },
    ]);
  });

  it('creates with the normalized path', async () => {
    const service = createRootFolderService({
      store: createFakeStore(),
      monitor: acceptAll,
    });
    const created = await service.create({ moduleId: 'movies', path: '/media/movies/' });
    expect(created).toMatchObject({ moduleId: 'movies', path: '/media/movies' });
    expect(await service.list()).toHaveLength(1);
  });

  it('allows several root folders per module while paths stay disjoint', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv-hd')]),
      monitor: acceptAll,
    });
    await expect(
      service.create({ moduleId: 'tv', path: '/media/tv-sd' }),
    ).resolves.toMatchObject({ moduleId: 'tv', path: '/media/tv-sd' });
  });

  it('rejects a duplicate path with 409 path_conflict', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: acceptAll,
    });
    await expectError(
      service.create({ moduleId: 'movies', path: '/media/tv/' }),
      409,
      'path_conflict',
    );
  });

  it('rejects overlapping paths in both directions with 409 path_overlap', async () => {
    const existing = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: acceptAll,
    });
    await expectError(
      existing.create({ moduleId: 'tv', path: '/media/tv/shows' }),
      409,
      'path_overlap',
    );
    const nested = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv/shows')]),
      monitor: acceptAll,
    });
    await expectError(
      nested.create({ moduleId: 'tv', path: '/media/tv' }),
      409,
      'path_overlap',
    );
  });

  it('updates module and path, and never conflicts with itself', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: acceptAll,
    });
    const updated = await service.update('rf-1', { moduleId: 'movies', path: '/media/tv/' });
    expect(updated).toMatchObject({ id: 'rf-1', moduleId: 'movies', path: '/media/tv' });

    const renamed = await service.update('rf-1', { moduleId: 'movies', path: '/media/films' });
    expect(renamed).toMatchObject({ path: '/media/films' });
  });

  it('rejects updates onto a conflicting path and for unknown ids', async () => {
    const service = createRootFolderService({
      store: createFakeStore([
        row('rf-1', 'tv', '/media/tv'),
        row('rf-2', 'movies', '/media/movies'),
      ]),
      monitor: acceptAll,
    });
    await expectError(
      service.update('rf-1', { moduleId: 'tv', path: '/media/movies/sub' }),
      409,
      'path_overlap',
    );
    await expectError(
      service.update('rf-9', { moduleId: 'tv', path: '/media/other' }),
      404,
      'not_found',
    );
  });

  it('removes existing folders and 404s on unknown ids', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: acceptAll,
    });
    await service.remove('rf-1');
    expect(await service.list()).toHaveLength(0);
    await expectError(service.remove('rf-1'), 404, 'not_found');
  });
});

describe('createRootFolderService save-time path check (issue #337)', () => {
  it.each([
    ['not_found', 400, 'path_not_found'],
    ['not_a_directory', 400, 'not_a_directory'],
    ['no_permission', 400, 'path_not_readable'],
    ['unresponsive', 503, 'path_unresponsive'],
    ['io_error', 503, 'path_io_error'],
    ['unknown', 503, 'path_not_checked'],
  ] as const)('refuses to save a folder that is %s, storing nothing', async (state, status, code) => {
    const service = createRootFolderService({
      store: createFakeStore(),
      monitor: monitorFinding(state).monitor,
    });
    await expectError(service.create({ moduleId: 'tv', path: '/media/tv' }), status, code);
    expect(await service.list()).toHaveLength(0);
  });

  it('saves a read-only folder and says so (#604)', async () => {
    const service = createRootFolderService({
      store: createFakeStore(),
      monitor: monitorFinding('read_only').monitor,
    });
    await expect(service.create({ moduleId: 'tv', path: '/media/tv' })).resolves.toMatchObject({
      path: '/media/tv',
      state: 'read_only',
    });
  });

  it('rejects an update whose path the probe rejects', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: monitorFinding('not_a_directory').monitor,
    });
    await expectError(
      service.update('rf-1', { moduleId: 'movies', path: '/media/movies' }),
      400,
      'not_a_directory',
    );
    // The stored row survives the rejected save.
    expect(await service.list()).toEqual([
      { id: 'rf-1', moduleId: 'tv', path: '/media/tv', createdAt: '2026-12-10T00:00:00.000Z', state: 'not_a_directory', checkedAt: '2026-12-27T00:00:00.000Z' },
    ]);
  });

  it('probes the normalized path, and only when no conflict rejected first', async () => {
    const { monitor, checked } = monitorFinding('writable');
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor,
    });
    await service.create({ moduleId: 'movies', path: '/media/movies/' });
    await service.update('rf-1', { moduleId: 'tv', path: '/media/tv-hd' });
    expect(checked).toEqual(['/media/movies', '/media/tv-hd']);

    // A duplicate path fails with 409 before the probe runs.
    await expectError(
      service.create({ moduleId: 'movies', path: '/media/movies' }),
      409,
      'path_conflict',
    );
    expect(checked).toHaveLength(2);
  });

  it('changes only the module without probing, so an offline mount does not block it', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: monitorFinding('not_found').monitor,
    });
    await expect(
      service.update('rf-1', { moduleId: 'movies', path: '/media/tv/' }),
    ).resolves.toMatchObject({ moduleId: 'movies', path: '/media/tv' });
  });

  it('rejects an overlap that another save created while the probe was running', async () => {
    // Both saves pass the first conflict check before either probe answers.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let probes = 0;
    const service = createRootFolderService({
      store: createFakeStore([row('rf-x', 'books', '/media/books')]),
      monitor: {
        status: acceptAll.status,
        check: async (path) => {
          probes += 1;
          if (probes === 3) release();
          await gate;
          return acceptAll.check(path);
        },
      },
    });

    const results = await Promise.allSettled([
      service.create({ moduleId: 'tv', path: '/data/media' }),
      service.create({ moduleId: 'tv', path: '/data/media/tv' }),
      service.update('rf-x', { moduleId: 'books', path: '/data/media/books' }),
    ]);

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    for (const result of results.slice(1)) {
      expect(result).toMatchObject({ reason: { status: 409, code: 'path_overlap' } });
    }
    // The rejected saves do not block the queue for later ones.
    await expect(
      service.create({ moduleId: 'music', path: '/data/music' }),
    ).resolves.toMatchObject({ path: '/data/music' });
  });
});

describe('createRootFolderService watcher notification (#647)', () => {
  it('tells the watcher after a folder is added, moved or removed', async () => {
    const onChanged = vi.fn();
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: acceptAll,
      onChanged,
    });
    await service.create({ moduleId: 'movies', path: '/media/movies' });
    await service.update('rf-1', { moduleId: 'tv', path: '/media/tv-hd' });
    await service.remove('rf-1');
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

  it('does not tell the watcher about a save that failed', async () => {
    const onChanged = vi.fn();
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
      monitor: acceptAll,
      onChanged,
    });
    await expectError(
      service.create({ moduleId: 'movies', path: '/media/tv' }),
      409,
      'path_conflict',
    );
    await expectError(service.remove('rf-9'), 404, 'not_found');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('a watcher that cannot be told does not fail the save', async () => {
    // Run-and-forgotten both ways: the callback throwing, and the reconcile
    // it started failing later, are the watcher's problems, not the save's.
    const service = createRootFolderService({
      store: createFakeStore(),
      monitor: acceptAll,
      onChanged: () => {
        throw new Error('watcher down');
      },
    });
    await expect(
      service.create({ moduleId: 'movies', path: '/media/movies' }),
    ).resolves.toMatchObject({ path: '/media/movies' });

    const rejecting = createRootFolderService({
      store: createFakeStore(),
      monitor: acceptAll,
      onChanged: async () => {
        throw new Error('reconcile failed');
      },
    });
    await expect(
      rejecting.create({ moduleId: 'movies', path: '/media/movies' }),
    ).resolves.toMatchObject({ path: '/media/movies' });
  });
});

describe('checking a folder and scanning it (issue #645)', () => {
  function setup(state: RootFolderState = 'writable') {
    const scan = vi.fn(async (_id: string) => 'job');
    const { monitor, checked } = monitorFinding(state);
    const store = createFakeStore([row('tv', 'tv', '/media/tv')]);
    return { service: createRootFolderService({ store, monitor, scan }), scan, checked };
  }

  it('looks for the files of a folder that is new, moved or for another module', async () => {
    const { service, scan } = setup();
    const { id } = await service.create({ moduleId: 'movies', path: '/media/movies' });
    expect(scan.mock.calls).toEqual([[id]]);
    await service.update('tv', { moduleId: 'tv', path: '/media/tv/' });
    expect(scan).toHaveBeenCalledTimes(1);
    await service.update('tv', { moduleId: 'tv', path: '/media/series' });
    await service.update('tv', { moduleId: 'movies', path: '/media/series' });
    expect(scan).toHaveBeenCalledTimes(3);
  });

  it('saves a folder also when no scan can be started', async () => {
    const { service, scan } = setup();
    scan.mockRejectedValue(new Error('redis is down'));
    await expect(
      service.create({ moduleId: 'movies', path: '/media/movies' }),
    ).resolves.toMatchObject({ path: '/media/movies' });
  });

  it('answers the state of a path without saving it', async () => {
    const { service, scan } = setup('not_found');
    expect(await service.checkPath({ path: '/media//films/' })).toEqual({
      path: '/media/films',
      state: 'not_found',
    });
    expect(await service.list()).toHaveLength(1);
    expect(scan).not.toHaveBeenCalled();
    await expectError(service.checkPath({ path: '/media/tv' }), 409, 'path_conflict');
    // The folder that is being edited.
    expect(await service.checkPath({ path: '/media/tv', rootFolderId: 'tv' })).toMatchObject({
      state: 'not_found',
    });
    await expectError(service.checkPath({ path: 'media' }), 400, 'invalid_path');
  });

  it('checks a saved folder again', async () => {
    const { service, checked } = setup('unresponsive');
    expect(await service.check('tv')).toMatchObject({ id: 'tv', state: 'unresponsive' });
    expect(checked).toEqual(['/media/tv']);
    await expectError(service.check('gone'), 404, 'not_found');
  });
});
