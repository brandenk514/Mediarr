import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import type { BooksMetadataProvider } from '@mediarr/module-books';
import type { MovieMetadataProvider } from '@mediarr/module-movies';
import type { TvIdentifyProvider } from '@mediarr/module-tv';
import type { Logger } from '../lib/logger.js';
import type { FsGate } from '../media-files/fs-gate.js';
import type { LibraryIdentifyDeps, LibraryIdentifySummary } from './job.js';
import { createWorkGate } from '../library-source/work-gate.js';
import { startLibraryIdentify } from './worker.js';

const mocks = vi.hoisted(() => ({
  runLibraryIdentify: vi.fn(),
  identifyTv: vi.fn(),
  identifyMovie: vi.fn(),
  identifyMusic: vi.fn(),
  handlers: {} as Record<string, () => Promise<void>>,
}));

vi.mock('./job.js', () => ({ runLibraryIdentify: mocks.runLibraryIdentify }));
vi.mock('@mediarr/module-tv', async (original) => ({
  ...(await original<object>()),
  createTvIdentifier: () => mocks.identifyTv,
}));
vi.mock('@mediarr/module-movies', async (original) => ({
  ...(await original<object>()),
  identifyMovieFile: mocks.identifyMovie,
}));
vi.mock('@mediarr/module-music', async (original) => ({
  ...(await original<object>()),
  createMusicIdentifier: () => mocks.identifyMusic,
}));
vi.mock('@mediarr/queue', async (original) => ({
  ...(await original<object>()),
  createQueue: () => ({ add: vi.fn(), upsertJobScheduler: vi.fn(), close: vi.fn() }),
  createWorker: (_: unknown, handlers: Record<string, () => Promise<void>>) => {
    mocks.handlers = handlers;
    return { close: vi.fn() };
  },
  attachJobFailureLogging: vi.fn(),
  attachJobOutcomeRecording: vi.fn(),
}));

describe('the metadata refresh for titles that were just added (#641)', () => {
  const keys = new Set<string>();
  const redis = {
    set: async (key: string) => keys.add(key),
    exists: async (key: string) => Number(keys.has(key)),
    del: async (key: string) => keys.delete(key),
  } as unknown as Redis;
  const onTitlesAdded = {
    movies: vi.fn(async () => 'job'),
    tv: vi.fn(async () => 'job'),
    music: vi.fn(async () => 'job'),
  };
  type Module = keyof typeof onTitlesAdded;

  beforeEach(() => {
    keys.clear();
    for (const refresh of Object.values(onTitlesAdded)) refresh.mockClear();
    mocks.identifyTv.mockResolvedValue({ outcome: 'linked', created: true });
    mocks.identifyMovie.mockResolvedValue({ outcome: 'linked', created: true });
    mocks.identifyMusic.mockResolvedValue({ outcome: 'linked', created: true });
  });

  const start = ({ hasTmdb = true } = {}) =>
    startLibraryIdentify({
      db: {} as MediarrDb,
      redis,
      connection: {} as never,
      gate: {} as FsGate,
      workGate: createWorkGate(),
      metadataProvider: hasTmdb ? ({} as MovieMetadataProvider) : null,
      tvMetadataProvider: hasTmdb ? ({} as TvIdentifyProvider) : null,
      booksMetadataProvider: {} as BooksMetadataProvider,
      onTitlesAdded,
      onFinished: async () => {},
      logger: { info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    });

  /** A run that links one file of each of these modules. */
  async function runJob(
    linked: Module[],
    options: { endedReason?: LibraryIdentifySummary['endedReason']; during?: () => void } = {},
  ) {
    mocks.runLibraryIdentify.mockImplementationOnce(async (deps: LibraryIdentifyDeps) => {
      const identify = {
        movies: () => deps.movieIdentify({} as never),
        tv: () => deps.tvIdentify({} as never),
        music: () => deps.musicIdentify({} as never, {} as never),
      };
      for (const module of ['movies', 'tv', 'music'] as const) {
        if (linked.includes(module)) await identify[module]();
        options.during?.();
        // As the real run: a shutdown ends it before the module is done.
        if (deps.signal.aborted) return {};
        await deps.onModuleDone(module);
      }
      return { endedReason: options.endedReason };
    });
    for (const handler of Object.values(mocks.handlers)) await handler();
  }

  it.each(['movies', 'tv', 'music'] as const)('starts once for %s', async (module) => {
    const worker = await start();
    await runJob([]);
    expect(onTitlesAdded[module]).not.toHaveBeenCalled();
    await runJob([module]);
    await runJob([]);
    for (const [name, refresh] of Object.entries(onTitlesAdded)) {
      expect(refresh).toHaveBeenCalledTimes(name === module ? 1 : 0);
    }
    await worker.close();
  });

  it('starts for movies before the run comes to the next module', async () => {
    const worker = await start();
    mocks.identifyMusic.mockImplementationOnce(async () => {
      expect(onTitlesAdded.movies).toHaveBeenCalledTimes(1);
      return { outcome: 'linked', created: false };
    });
    await runJob(['movies', 'music']);
    expect(mocks.identifyMusic).toHaveBeenCalled();
    expect(onTitlesAdded.music).not.toHaveBeenCalled();
    await worker.close();
  });

  it('starts for a known movie that got another file, and perhaps its TMDB id', async () => {
    mocks.identifyMovie.mockResolvedValue({ outcome: 'version', movieId: 'movie' });
    const worker = await start();
    await runJob(['movies']);
    expect(onTitlesAdded.movies).toHaveBeenCalledTimes(1);
    await worker.close();
  });

  it('waits with series, but not with movies, when a provider ended the run', async () => {
    const worker = await start();
    await runJob(['movies', 'tv'], { endedReason: 'unreachable' });
    expect(onTitlesAdded.movies).toHaveBeenCalledTimes(1);
    expect(onTitlesAdded.tv).not.toHaveBeenCalled();
    await runJob([]);
    expect(onTitlesAdded.movies).toHaveBeenCalledTimes(1);
    expect(onTitlesAdded.tv).toHaveBeenCalledTimes(1);
    await worker.close();
  });

  it.each(['movies', 'tv'] as const)(
    'waits with %s for the next start when a shutdown cut the run short',
    async (module) => {
      const worker = await start();
      await runJob([module], {
        during: () => {
          if (keys.size > 0) void worker.close();
        },
      });
      expect(onTitlesAdded[module]).not.toHaveBeenCalled();
      const next = await start();
      await runJob([]);
      expect(onTitlesAdded[module]).toHaveBeenCalledTimes(1);
      await next.close();
    },
  );

  it('asks nobody about movies and series without a TMDB key', async () => {
    const worker = await start({ hasTmdb: false });
    await runJob(['movies', 'tv', 'music']);
    expect(onTitlesAdded.movies).not.toHaveBeenCalled();
    expect(onTitlesAdded.tv).not.toHaveBeenCalled();
    expect(onTitlesAdded.music).toHaveBeenCalledTimes(1);
    await worker.close();
  });

  it('tries again with the next run when the refresh could not be started', async () => {
    onTitlesAdded.movies.mockRejectedValueOnce(new Error('Redis is away'));
    const worker = await start();
    await runJob(['movies']);
    await runJob([]);
    expect(onTitlesAdded.movies).toHaveBeenCalledTimes(2);
    await worker.close();
  });
});
