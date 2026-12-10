import { describe, expect, it } from 'vitest';
import type { RootFolderModule } from '@mediarr/shared';
import {
  createRootFolderService,
  normalizeRootFolderPath,
  RootFolderError,
  rootFolderPathsOverlap,
} from './service.js';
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
    });
    expect(await service.list()).toEqual([
      { id: 'rf-1', moduleId: 'tv', path: '/media/tv', createdAt: '2026-12-10T00:00:00.000Z' },
    ]);
  });

  it('creates with the normalized path', async () => {
    const service = createRootFolderService({ store: createFakeStore() });
    const created = await service.create({ moduleId: 'movies', path: '/media/movies/' });
    expect(created).toMatchObject({ moduleId: 'movies', path: '/media/movies' });
    expect(await service.list()).toHaveLength(1);
  });

  it('allows several root folders per module while paths stay disjoint', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv-hd')]),
    });
    await expect(
      service.create({ moduleId: 'tv', path: '/media/tv-sd' }),
    ).resolves.toMatchObject({ moduleId: 'tv', path: '/media/tv-sd' });
  });

  it('rejects a duplicate path with 409 path_conflict', async () => {
    const service = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv')]),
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
    });
    await expectError(
      existing.create({ moduleId: 'tv', path: '/media/tv/shows' }),
      409,
      'path_overlap',
    );
    const nested = createRootFolderService({
      store: createFakeStore([row('rf-1', 'tv', '/media/tv/shows')]),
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
    });
    await service.remove('rf-1');
    expect(await service.list()).toHaveLength(0);
    await expectError(service.remove('rf-1'), 404, 'not_found');
  });
});