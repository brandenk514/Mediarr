import { describe, expect, it, vi } from 'vitest';
import { MediaFileError } from '../media-files/access.js';
import type { BookFileEvidence, BookIdentifyOutcome } from '@mediarr/module-books';
import type { MusicFileEvidence, MusicIdentifyOutcome } from '@mediarr/module-music';
import type { MovieFileEvidence, MovieIdentifyOutcome } from '@mediarr/module-movies';
import type { Logger } from '../lib/logger.js';
import type { ReadBook } from './book-reader.js';
import { runLibraryIdentify, type LibraryIdentifyDeps } from './job.js';
import type { ReadMusic } from './music-reader.js';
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
    candidates: null,
    chosen: null,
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
    isAloneBookInFolder: async () => true,
  };
  return { store, states, pendingCalls: () => pending };
}

function depsFor(
  store: LibraryIdentifyStore,
  overrides: {
    movieIdentify?: (evidence: MovieFileEvidence) => Promise<MovieIdentifyOutcome>;
    tvIdentify?: LibraryIdentifyDeps['tvIdentify'];
    bookIdentify?: LibraryIdentifyDeps['bookIdentify'];
    musicIdentify?: LibraryIdentifyDeps['musicIdentify'];
    promoteVersions?: () => Promise<number>;
    onModuleDone?: LibraryIdentifyDeps['onModuleDone'];
    readNfo?: (file: PendingFileRow) => Promise<MovieFileEvidence['nfo']>;
    readBook?: ReadBook;
    readMusic?: ReadMusic;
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
    tvIdentify: overrides.tvIdentify ?? (async () => ({ outcome: 'version', seriesId: 'series' })),
    bookIdentify:
      overrides.bookIdentify ??
      (async (): Promise<BookIdentifyOutcome> => ({
        outcome: 'waiting',
        reason: 'invalid_response',
      })),
    // The music rules call no provider (#642): a file the tags and the
    // path cannot settle is recorded, never waited on.
    musicIdentify:
      overrides.musicIdentify ??
      (async (): Promise<MusicIdentifyOutcome> => ({
        outcome: 'unidentified',
        reason: 'no_clear_match',
        candidates: [],
      })),
    promoteVersions: overrides.promoteVersions ?? (async () => 0),
    onModuleDone: overrides.onModuleDone ?? (async () => {}),
    readNfo: overrides.readNfo ?? (async () => null),
    readBook: overrides.readBook ?? (async () => ({ sidecar: null, file: null, fileStatus: 'ok' })),
    readMusic: overrides.readMusic ?? (async () => ({ tags: null })),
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
  it('says when a module is done, also the one that the provider ended', async () => {
    const calls: string[] = [];
    const { store } = fakeStore([
      fileRow('m', 'a.mkv'),
      ...['b1', 'b2', 'b3'].map((id) => fileRow(id, `${id}.epub`, { module: 'books' })),
      fileRow('s', 'a.flac', { module: 'music' }),
    ]);
    const { endedReason } = await runLibraryIdentify(
      depsFor(store, {
        movieIdentify: async () => {
          calls.push('movie file');
          return { outcome: 'linked', movieId: 'movie', created: true };
        },
        bookIdentify: async () => {
          calls.push('book file');
          return { outcome: 'waiting', reason: 'unreachable' };
        },
        onModuleDone: async (module) => void calls.push(`${module} done`),
      }),
    );

    expect(endedReason).toBe('unreachable');
    expect(calls).toEqual([
      ...['movie file', 'movies done', 'tv done'],
      ...['book file', 'book file', 'book file', 'books done'],
    ]);
  });

  it('stores guesses for a file that was unidentified before, once they are new (#645)', async () => {
    const guesses = [{ tmdbId: 7, movieId: null, title: 'X', year: null }];
    // Postgres gives the keys back in another order.
    const same = [{ year: null, title: 'X', movieId: null, tmdbId: 7 }];
    const waiting = { module: 'tv', state: 'unidentified', reason: 'no_episode_number' } as const;
    const { store, states } = fakeStore([
      fileRow('lf-none', 'a.mkv', waiting),
      fileRow('lf-same', 'b.mkv', { ...waiting, candidates: same }),
      fileRow('lf-lost', 'c.mkv', { ...waiting, candidates: same }),
    ]);
    await runLibraryIdentify(
      depsFor(store, {
        tvIdentify: async ({ id }) => ({
          ...{ outcome: 'unidentified', reason: 'no_episode_number' },
          // TMDB did not answer for the last one.
          candidates: id === 'lf-lost' ? [] : guesses,
        }),
      }),
    );
    expect(states).toEqual([
      { id: 'lf-none', state: 'unidentified', reason: 'no_episode_number', candidates: guesses },
    ]);
  });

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

  it('routes book files to the book rules and builds their evidence (#643)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'Frank Herbert/Dune (1965)/Dune - Frank Herbert.epub', { module: 'books' }),
    ]);
    const seen: BookFileEvidence[] = [];
    const summary = await runLibraryIdentify(
      depsFor(store, {
        bookIdentify: async (evidence) => {
          seen.push(evidence);
          return { outcome: 'linked', bookId: 'book-1', created: true };
        },
        readBook: async () => ({
          sidecar: null,
          file: {
            title: 'Dune',
            authors: ['Frank Herbert'],
            isbn10: null,
            isbn13: '9780441013593',
            language: 'en',
            series: null,
            publisher: null,
            year: 1965,
            source: 'opf',
          },
          fileStatus: 'ok',
        }),
      }),
    );

    // The reader's facts ride in the evidence as they are (#643): the
    // rules merge them with the path, and the run records what they
    // settle — the book born here counts like a movie's.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      fileId: 'lf-a',
      filePath: 'Frank Herbert/Dune (1965)/Dune - Frank Herbert.epub',
      absolutePath: `${ROOT}/Frank Herbert/Dune (1965)/Dune - Frank Herbert.epub`,
      sidecar: null,
      file: {
        title: 'Dune',
        authors: ['Frank Herbert'],
        isbn10: null,
        isbn13: '9780441013593',
        language: 'en',
        series: null,
        publisher: null,
        year: 1965,
        source: 'opf',
      },
      fileStatus: 'ok',
    });
    expect(summary).toMatchObject({ processed: 1, linked: 1, created: 1 });
    expect(states).toEqual([{ id: 'lf-a', state: 'identified', reason: null, candidates: null }]);
  });

  it('leaves the book file waiting when its container read cannot happen right now (#643)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'a.epub', { module: 'books' }),
      fileRow('lf-b', 'b.epub', { module: 'books' }),
    ]);
    const summary = await runLibraryIdentify(
      depsFor(store, {
        readBook: async (file) => {
          if (file.path === 'a.epub') {
            throw new MediaFileError('folder_unresponsive');
          }
          return { sidecar: null, file: null, fileStatus: 'ok' };
        },
        bookIdentify: async () => ({ outcome: 'linked', bookId: 'book-1', created: false }),
      }),
    );

    // The folder did not answer: the read error is not "no details" — the
    // file waits for the next run, and the run goes on past it (#687
    // review's rule, the book reader's).
    expect(summary).toMatchObject({ processed: 2, linked: 1, waiting: 1 });
    expect(states).toEqual([{ id: 'lf-b', state: 'identified', reason: null, candidates: null }]);
  });

  it('records an unreadable book file with its reason and goes on (#643)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'a-bomb.epub', { module: 'books' }),
      fileRow('lf-b', 'b.epub', { module: 'books' }),
    ]);
    const summary = await runLibraryIdentify(
      depsFor(store, {
        readBook: async (file) => ({
          sidecar: null,
          file: null,
          fileStatus: file.path === 'a-bomb.epub' ? 'unreadable' : 'ok',
        }),
        bookIdentify: async (evidence) =>
          evidence.fileStatus === 'unreadable'
            ? { outcome: 'unidentified', reason: 'unreadable_file', candidates: [] }
            : { outcome: 'linked', bookId: 'book-1', created: false },
      }),
    );

    // One bad file is recorded with its reason code, and the scan goes on
    // past it (#643). The reason is never re-tried — the store's pending
    // only re-tries `no_tracked_match` — and an admin's removal resets the
    // file to `new` (#521).
    expect(summary).toMatchObject({ processed: 2, linked: 1, unidentified: 1 });
    expect(states).toEqual([
      { id: 'lf-a', state: 'unidentified', reason: 'unreadable_file', candidates: [] },
      { id: 'lf-b', state: 'identified', reason: null, candidates: null },
    ]);
  });

  it('routes music files to the music rules and builds their evidence (#642)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'Radiohead/OK Computer (1997)/01 - Airbag.flac', { module: 'music' }),
    ]);
    const tags = {
      title: 'Airbag',
      artist: 'Radiohead',
      album: 'OK Computer',
      albumArtist: 'Radiohead',
      date: '1997',
      originalDate: null,
      track: 1,
      disc: 1,
      compilation: false,
      musicBrainz: { releaseGroup: null, release: null, artists: [], albumArtists: [] },
    };
    const seen: MusicFileEvidence[] = [];
    const summary = await runLibraryIdentify(
      depsFor(store, {
        musicIdentify: async (evidence) => {
          seen.push(evidence);
          return { outcome: 'linked', albumId: 'album-1', created: true };
        },
        readMusic: async () => ({ tags }),
      }),
    );

    // The reader's tags ride in the evidence as they are (#642): the rules
    // merge them with the path, and the run records what they settle —
    // the album born here counts like a movie's.
    expect(seen).toEqual([
      {
        fileId: 'lf-a',
        filePath: 'Radiohead/OK Computer (1997)/01 - Airbag.flac',
        absolutePath: `${ROOT}/Radiohead/OK Computer (1997)/01 - Airbag.flac`,
        tags,
      },
    ]);
    expect(summary).toMatchObject({ processed: 1, linked: 1, created: 1 });
    expect(states).toEqual([{ id: 'lf-a', state: 'identified', reason: null, candidates: null }]);
  });

  it('leaves the music file waiting when its tag read cannot happen right now (#642)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'a.flac', { module: 'music' }),
      fileRow('lf-b', 'b.flac', { module: 'music' }),
    ]);
    const summary = await runLibraryIdentify(
      depsFor(store, {
        readMusic: async (file) => {
          if (file.path === 'a.flac') {
            throw new MediaFileError('file_not_readable');
          }
          return { tags: null };
        },
        musicIdentify: async () => ({ outcome: 'linked', albumId: 'album-1', created: false }),
      }),
    );

    // The read could not run now: the file waits for the next run rather
    // than being identified by its path now, and the run goes on past it
    // (#687 review's rule, the music reader's).
    expect(summary).toMatchObject({ processed: 2, linked: 1, waiting: 1 });
    expect(states).toEqual([{ id: 'lf-b', state: 'identified', reason: null, candidates: null }]);
  });

  it('comes back to a music file that waits for its folder, once and at the end (#714 review)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'x/a.flac', { module: 'music' }),
      fileRow('lf-b', 'x/b.flac', { module: 'music' }),
    ]);
    const asked: Array<[string, boolean | undefined]> = [];
    const summary = await runLibraryIdentify(
      depsFor(store, {
        musicIdentify: async ({ filePath }, { canComeBack }) => {
          asked.push([filePath, canComeBack]);
          return filePath === 'x/a.flac' && canComeBack === true
            ? { outcome: 'later', isAlbumTagged: true }
            : { outcome: 'linked', albumId: 'album-1', created: false };
        },
      }),
    );
    expect(asked).toEqual([
      ['x/a.flac', true],
      ['x/b.flac', true],
      ['x/a.flac', false],
    ]);
    expect(summary).toMatchObject({ processed: 2, linked: 2 });
    expect(states.map((state) => state.id)).toEqual(['lf-b', 'lf-a']);
  });

  it('comes back to files with an album in their tags before the others (#714 second review)', async () => {
    const { store, states } = fakeStore([
      fileRow('lf-a', 'x/a.flac', { module: 'music' }),
      fileRow('lf-b', 'x/b.flac', { module: 'music' }),
    ]);
    await runLibraryIdentify(
      depsFor(store, {
        musicIdentify: async ({ filePath }, { canComeBack }) =>
          canComeBack === true
            ? { outcome: 'later', isAlbumTagged: filePath === 'x/b.flac' }
            : { outcome: 'linked', albumId: 'album-1', created: false },
      }),
    );
    expect(states.map((state) => state.id)).toEqual(['lf-b', 'lf-a']);
  });
});
