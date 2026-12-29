import { describe, expect, it, vi } from 'vitest';
import { MediaFileError } from '../media-files/access.js';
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
    firstSeenAt: new Date(0),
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
    pending: async ({ module, after, limit }) => {
      if (!ordered.some((row) => row.module === module)) return [];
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
      return ordered.slice(start).filter((row) => row.module === module).slice(0, limit);
    },
    setFileState: async (id, state, reason, candidates) => {
      states.push({ id, state, reason, candidates });
    },
    isAloneInFolder: async () => true,
  };
  return { store, states, pendingCalls: () => pending };
}

function depsFor(
  store: LibraryIdentifyStore,
  overrides: {
    movieIdentify?: (evidence: MovieFileEvidence) => Promise<MovieIdentifyOutcome>;
    tvIdentify?: LibraryIdentifyDeps['tvIdentify'];
    promoteVersions?: () => Promise<number>;
    readNfo?: (file: PendingFileRow) => Promise<MovieFileEvidence['nfo']>;
    signal?: AbortSignal;
    info?: ReturnType<typeof vi.fn>;
    warn?: ReturnType<typeof vi.fn>;
  } = {},
): LibraryIdentifyDeps {
  return {
    store,
    movieIdentify:
      overrides.movieIdentify ??
      (async (): Promise<MovieIdentifyOutcome> => ({
        outcome: 'waiting',
        reason: 'invalid_response',
      })),
    tvIdentify: overrides.tvIdentify ?? (async () => ({ outcome: 'version' })),
    promoteVersions: overrides.promoteVersions ?? (async () => 0),
    readNfo: overrides.readNfo ?? (async () => null),
    // The pino LogFn type only takes a bare vi.fn() under contextual typing;
    // the cast is the repo's pattern for a faked logger (mcp/tools.test.ts).
    logger: {
      info: overrides.info ?? vi.fn(),
      warn: overrides.warn ?? vi.fn(),
    } as unknown as Pick<Logger, 'info' | 'warn'>,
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
      // A waiting answer that may be per-response: it does not end the
      // run, and the file keeps its state (#687 review).
      ['lf-d', { outcome: 'waiting', reason: 'invalid_response' }],
    ]);
    const summary = await runLibraryIdentify(
      depsFor(store, {
        info,
        movieIdentify: async (evidence) =>
          outcomes.get(evidence.fileId) ?? { outcome: 'waiting', reason: 'invalid_response' },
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
          return { outcome: 'waiting', reason: 'invalid_response' };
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
          return { outcome: 'waiting', reason: 'invalid_response' };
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

  it('logs a file that throws with its static code and goes on (#687 review)', async () => {
    const { store, states } = fakeStore([fileRow('lf-a', 'a.mkv'), fileRow('lf-b', 'b.mkv')]);
    const warn = vi.fn();
    const summary = await runLibraryIdentify(
      depsFor(store, {
        warn,
        movieIdentify: async (evidence) => {
          if (evidence.fileId === 'lf-a') {
            throw new TypeError('Cannot read properties of undefined');
          }
          return { outcome: 'linked', movieId: 'movie-1', created: false };
        },
      }),
    );

    // One bad file used to end the run there — and every run after it,
    // leaving all later files `new`. It keeps its state, the failure is
    // logged with its static code, and the run goes on (#687 review).
    expect(summary).toEqual({
      processed: 2,
      linked: 1,
      created: 0,
      versions: 0,
      unidentified: 0,
      waiting: 0,
    });
    expect(states).toEqual([{ id: 'lf-b', state: 'identified', reason: null, candidates: null }]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ errorName: 'TypeError' }),
      'Library identification skipped a file',
    );
  });

  it('ends the run when the provider cannot be reached several times in a row (#687 review)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'a.mkv'),
      fileRow('lf-b', 'b.mkv'),
      fileRow('lf-c', 'c.mkv'),
      fileRow('lf-d', 'd.mkv'),
    ]);
    const info = vi.fn();
    const seen: string[] = [];
    const summary = await runLibraryIdentify(
      depsFor(store, {
        info,
        movieIdentify: async (evidence) => {
          seen.push(evidence.fileId);
          return { outcome: 'waiting', reason: 'unreachable' };
        },
      }),
    );

    // While TMDB cannot be reached, every further file would fail the same
    // way — 300 files made 300 failing calls. The run ends at the third
    // such answer; the files left wait anyway, and the next one tries
    // them (#687 review).
    expect(seen).toEqual(['lf-a', 'lf-b', 'lf-c']);
    expect(summary).toMatchObject({ processed: 3, waiting: 3, endedReason: 'unreachable' });
    expect(states).toEqual([]);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ endedReason: 'unreachable' }),
      'Library identification ended early — the provider could not be reached',
    );
  });

  it('does not let single slow lookups end the run (#687 review)', async () => {
    const { store, states } = fakeStore(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => fileRow(`lf-${name}`, `${name}.mkv`)),
    );
    const summary = await runLibraryIdentify(
      depsFor(store, {
        movieIdentify: async (evidence) =>
          evidence.fileId === 'lf-c' || evidence.fileId === 'lf-f'
            ? { outcome: 'linked', movieId: 'movie-1', created: false }
            : { outcome: 'waiting', reason: 'timeout' },
      }),
    );
    expect(summary).toMatchObject({ processed: 6, linked: 2, waiting: 4 });
    expect(summary.endedReason).toBeUndefined();
    expect(states.map((write) => write.id)).toEqual(['lf-c', 'lf-f']);
  });

  it('promotes versions even when no file waits, and goes on when that fails (#687 review)', async () => {
    const promoteVersions = vi.fn(async () => 1);
    await runLibraryIdentify(depsFor(fakeStore([]).store, { promoteVersions }));
    expect(promoteVersions).toHaveBeenCalledOnce();

    const { store, states } = fakeStore([fileRow('lf-a', 'a.mkv')]);
    await runLibraryIdentify(
      depsFor(store, {
        promoteVersions: async () => {
          throw new TypeError('failed');
        },
        movieIdentify: async () => ({ outcome: 'linked', movieId: 'movie-1', created: false }),
      }),
    );
    expect(states.map((write) => write.id)).toEqual(['lf-a']);
  });

  it('names the folder that holds the disc, not the disc folder (#687 review)', async () => {
    const seen: MovieFileEvidence[] = [];
    await runLibraryIdentify(
      depsFor(fakeStore([fileRow('lf-a', 'Heat (1995) {tmdb-949}/VIDEO_TS/VTS_01_1.VOB')]).store, {
        movieIdentify: async (evidence) => {
          seen.push(evidence);
          return { outcome: 'linked', movieId: 'movie-1', created: false };
        },
      }),
    );
    expect(seen[0]).toMatchObject({
      folderName: 'Heat (1995) {tmdb-949}',
      fileName: 'VTS_01_1.VOB',
      nameIds: { tmdbId: 949 },
    });
  });

  it('goes on past a waiting answer that may be per-response (#687 review)', async () => {
    const { store, states } = fakeStore([fileRow('lf-a', 'a.mkv'), fileRow('lf-b', 'b.mkv')]);
    const summary = await runLibraryIdentify(
      depsFor(store, {
        movieIdentify: async (evidence) =>
          evidence.fileId === 'lf-a'
            ? { outcome: 'waiting', reason: 'invalid_response' }
            : { outcome: 'linked', movieId: 'movie-1', created: false },
      }),
    );

    // A malformed upstream body may be per-response: the file waits, and
    // the run goes on — only the answers that mean the provider itself
    // cannot be reached end it.
    expect(summary).toEqual({
      processed: 2,
      linked: 1,
      created: 0,
      versions: 0,
      unidentified: 0,
      waiting: 1,
    });
    expect(states.map((write) => write.id)).toEqual(['lf-b']);
  });

  it('leaves the file waiting when its NFO cannot be read right now (#687 review)', async () => {
    const { store, states } = fakeStore([fileRow('lf-a', 'a.mkv'), fileRow('lf-b', 'b.mkv')]);
    const summary = await runLibraryIdentify(
      depsFor(store, {
        readNfo: async (file) => {
          if (file.path === 'a.mkv') {
            throw new MediaFileError('folder_unresponsive');
          }
          return null;
        },
        movieIdentify: async () => ({ outcome: 'linked', movieId: 'movie-1', created: false }),
      }),
    );

    // The folder did not answer: the NFO read error is not "no NFO" — the
    // file waits for the next run, because a match by name now would never
    // be corrected. The run goes on past it (#687 review).
    expect(summary).toMatchObject({ processed: 2, linked: 1, waiting: 1 });
    expect(states).toEqual([{ id: 'lf-b', state: 'identified', reason: null, candidates: null }]);
  });

  it('lets an unexpected store error end the run, to be logged as a failed job', async () => {
    // The per-file handling covers the files; a store failure is the run's
    // own infrastructure failing, and it ends the run to be logged.
    const { store } = fakeStore([fileRow('lf-a', 'a.mkv')]);
    const failingStore: LibraryIdentifyStore = {
      ...store,
      pending: async () => {
        throw new Error('database down');
      },
    };
    await expect(runLibraryIdentify(depsFor(failingStore))).rejects.toThrow('database down');
  });

  it('counts one answer for a whole folder as one failure (#641)', async () => {
    const files = Array.from({ length: 5 }, (_, n) =>
      fileRow(`lf-${n}`, `Show ${n > 2 ? n : 0}/${n}.mkv`, { module: 'tv' }),
    );
    const { store } = fakeStore(files);
    const seen = new Set<string>();
    const summary = await runLibraryIdentify(
      depsFor(store, {
        tvIdentify: async ({ path }) => {
          const folder = path.split('/')[0]!;
          const repeated = seen.has(folder);
          seen.add(folder);
          return { outcome: 'waiting', reason: 'unreachable', repeated };
        },
      }),
    );
    // Three folders, not three files, end the run.
    expect(summary).toMatchObject({ processed: 5, waiting: 5, endedReason: 'unreachable' });
  });
});
