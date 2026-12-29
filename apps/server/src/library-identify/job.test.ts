import { describe, expect, it, vi } from 'vitest';
import type { MovieFileEvidence, MovieIdentifyOutcome } from '@mediarr/module-movies';
import type { Logger } from '../lib/logger.js';
import { runLibraryIdentify, type LibraryIdentifyDeps } from './job.js';
import type { LibraryIdentifyStore, PendingFileRow } from './store.js';

/**
 * The identification run (M25, issue #640): what the module rules settle,
 * the table records; what they cannot, the candidates ride for #645; the
 * shutdown stops the run and leaves the rest waiting. The fake store pages
 * by the same (root folder, path) order the SQL uses, so the run's cursor
 * is tested the way the database behaves.
 */

const ROOT = '/media/movies';

function fileRow(id: string, path: string, overrides: Partial<PendingFileRow> = {}): PendingFileRow {
  return {
    id,
    rootFolderId: 'rf-1',
    rootPath: ROOT,
    module: 'movies',
    path,
    state: 'new',
    reason: null,
    ...overrides,
  };
}

interface StateWrite {
  id: string;
  state: string;
  reason: string | null;
  candidates: unknown;
}

function fakeStore(all: PendingFileRow[]): {
  store: LibraryIdentifyStore;
  states: StateWrite[];
  pendingCalls: () => number;
} {
  const states: StateWrite[] = [];
  let pending = 0;
  const ordered = [...all].sort((a, b) =>
    a.rootFolderId === b.rootFolderId ? (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : a.rootFolderId < b.rootFolderId ? -1 : 1,
  );
  const store: LibraryIdentifyStore = {
    pending: async ({ after, limit }) => {
      pending += 1;
      let start = 0;
      if (after !== null) {
        start = ordered.findIndex(
          (row) =>
            row.rootFolderId > after.rootFolderId ||
            (row.rootFolderId === after.rootFolderId && row.path > after.path),
        );
        if (start === -1) start = ordered.length;
      }
      return ordered.slice(start, start + limit);
    },
    setFileState: async (id, state, reason, candidates) => {
      states.push({ id, state, reason, candidates });
    },
  };
  return { store, states, pendingCalls: () => pending };
}

function depsFor(
  store: LibraryIdentifyStore,
  overrides: {
    movieIdentify?: (evidence: MovieFileEvidence) => Promise<MovieIdentifyOutcome>;
    readNfo?: (file: PendingFileRow) => Promise<MovieFileEvidence['nfo']>;
    signal?: AbortSignal;
    info?: ReturnType<typeof vi.fn>;
  } = {},
): LibraryIdentifyDeps {
  return {
    store,
    movieIdentify: overrides.movieIdentify ?? (async () => ({ outcome: 'waiting' }) as MovieIdentifyOutcome),
    readNfo: overrides.readNfo ?? (async () => null),
    // The pino LogFn type only takes a bare vi.fn() under contextual typing;
    // the cast is the repo's pattern for a faked logger (mcp/tools.test.ts).
    logger: { info: overrides.info ?? vi.fn() } as unknown as Pick<Logger, 'info'>,
    signal: overrides.signal ?? new AbortController().signal,
  };
}

describe('runLibraryIdentify', () => {
  it('settles each outcome the way the table records it', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'a.mkv'),
      fileRow('lf-b', 'b.mkv'),
      fileRow('lf-c', 'c.mkv'),
      fileRow('lf-d', 'd.mkv'),
    ]);
    const info = vi.fn();
    const candidates = [{ tmdbId: 603, movieId: null, title: 'X', year: null }];
    const outcomes = new Map<string, MovieIdentifyOutcome>([
      ['lf-a', { outcome: 'linked', movieId: 'movie-1', created: true }],
      ['lf-b', { outcome: 'version', movieId: 'movie-2' }],
      ['lf-c', { outcome: 'unidentified', reason: 'no_clear_match', candidates }],
      ['lf-d', { outcome: 'waiting' }],
    ]);
    const summary = await runLibraryIdentify(
      depsFor(store, {
        info,
        movieIdentify: async (evidence) => outcomes.get(evidence.fileId) ?? { outcome: 'waiting' },
      }),
    );

    expect(summary).toEqual({
      processed: 4,
      linked: 1,
      created: 1,
      versions: 1,
      unidentified: 1,
      waiting: 1,
    });
    expect(states).toEqual([
      { id: 'lf-a', state: 'identified', reason: null, candidates: null },
      { id: 'lf-b', state: 'identified', reason: null, candidates: null },
      {
        id: 'lf-c',
        state: 'unidentified',
        reason: 'no_clear_match',
        candidates,
      },
    ]);
    // The waiting file keeps its state for the next run (#640).
    expect(states.some((write) => write.id === 'lf-d')).toBe(false);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ processed: 4 }),
      'Library identification completed',
    );
  });

  it('builds the evidence from the row, the folder and the name', async () => {
    const { store } = fakeStore([
      fileRow('lf-1', 'Dune (2021)/Dune.2021.1080p.BluRay.x264.mkv'),
      fileRow('lf-2', 'Root.Level.mkv'),
      fileRow('lf-3', 'Dune {tmdb-43863} [imdbid-tt0133093]/Dune.2021.mkv'),
    ]);
    const seen: MovieFileEvidence[] = [];
    await runLibraryIdentify(
      depsFor(store, {
        movieIdentify: async (evidence) => {
          seen.push(evidence);
          return { outcome: 'waiting' };
        },
        readNfo: async () => ({ tmdbId: null, imdbId: null, title: 'NFO Title', year: null }),
      }),
    );

    // The store answers in the table's order, not the seeded one.
    const byId = new Map(seen.map((row) => [row.fileId, row]));
    expect(byId.get('lf-1')).toEqual({
      fileId: 'lf-1',
      filePath: 'Dune (2021)/Dune.2021.1080p.BluRay.x264.mkv',
      absolutePath: `${ROOT}/Dune (2021)/Dune.2021.1080p.BluRay.x264.mkv`,
      folderName: 'Dune (2021)',
      fileName: 'Dune.2021.1080p.BluRay.x264.mkv',
      nameIds: { tmdbId: null, imdbId: null },
      nfo: { tmdbId: null, imdbId: null, title: 'NFO Title', year: null },
    });
    // A file in the root folder itself has no folder name.
    expect(byId.get('lf-2')?.folderName).toBeNull();
    // The tags in the folder name are the file's ids (#640).
    expect(byId.get('lf-3')?.nameIds).toEqual({ tmdbId: 43863, imdbId: 'tt0133093' });
  });

  it('pages through the waiting files in the table order', async () => {
    const files = Array.from({ length: 150 }, (_unused, index) =>
      fileRow(`lf-${index}`, `movie-${String(index).padStart(3, '0')}.mkv`),
    );
    const { store, pendingCalls } = fakeStore(files);
    const seen: string[] = [];
    const summary = await runLibraryIdentify(
      depsFor(store, {
        movieIdentify: async (evidence) => {
          seen.push(evidence.fileId);
          return { outcome: 'waiting' };
        },
      }),
    );

    expect(summary.processed).toBe(150);
    expect(new Set(seen).size).toBe(150);
    expect(pendingCalls()).toBe(2);
  });

  it('stops at the shutdown and leaves the rest waiting', async () => {
    const { store, states } = fakeStore([fileRow('lf-a', 'a.mkv'), fileRow('lf-b', 'b.mkv')]);
    const controller = new AbortController();
    const info = vi.fn();
    const summary = await runLibraryIdentify(
      depsFor(store, {
        info,
        signal: controller.signal,
        movieIdentify: async () => {
          controller.abort();
          return { outcome: 'linked', movieId: 'movie-1', created: false };
        },
      }),
    );

    // The first file settled; the shutdown stopped the run before the second.
    expect(summary).toMatchObject({ processed: 1, linked: 1 });
    expect(states.map((write) => write.id)).toEqual(['lf-a']);
    expect(info.mock.calls.at(-1)?.[1]).toBe(
      'Library identification interrupted by the shutdown',
    );
  });

  it('lets an unexpected error end the run, to be logged as a failed job', async () => {
    const { store } = fakeStore([fileRow('lf-a', 'a.mkv')]);
    await expect(
      runLibraryIdentify(
        depsFor(store, {
          movieIdentify: async () => {
            throw new Error('database down');
          },
        }),
      ),
    ).rejects.toThrow('database down');
  });
});