import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { BooksMetadataProvider } from '@mediarr/module-books';
import type { MusicMetadataProvider } from '@mediarr/module-music';
import { JOB_NAMES } from '@mediarr/queue';
import type { Redis } from 'ioredis';
import type { Logger } from '../lib/logger.js';
import type { AddedAlbumsResult } from './added-albums.js';
import { dailyCutoffDay, refreshCutoffDay, startMetadataRefresh } from './worker.js';

const mocks = vi.hoisted(() => ({
  add: vi.fn(async (..._args: unknown[]) => ({ id: 'job' })),
  runAdded: vi.fn(),
  handlers: {} as Record<string, (job: { data: unknown }) => Promise<void>>,
}));

vi.mock('./added-albums.js', async (original) => ({
  ...(await original<object>()),
  runAddedAlbumsRefresh: mocks.runAdded,
}));
vi.mock('@mediarr/queue', async (original) => ({
  ...(await original<object>()),
  createQueue: () => ({ add: mocks.add, upsertJobScheduler: vi.fn(), close: vi.fn() }),
  createWorker: (_connection: unknown, handlers: typeof mocks.handlers) => {
    mocks.handlers = handlers;
    return { close: vi.fn() };
  },
  attachJobFailureLogging: vi.fn(),
  attachJobOutcomeRecording: vi.fn(),
}));

describe('dailyCutoffDay (#596 review — the daily scope)', () => {
  it('is the day two weeks before the evaluation day', () => {
    // The review (#596): "titles without a date, or with one that is in the
    // future or recent, are worth a daily look; the rest can wait for
    // weeks." Two weeks is the recent window a date must fall in — or be
    // after — to be asked for every day.
    expect(dailyCutoffDay(new Date('2026-12-29T12:00:00.000Z'))).toBe('2026-12-15');
  });

  it('rolls over the month and year boundaries', () => {
    expect(dailyCutoffDay(new Date('2026-01-05T00:00:00.000Z'))).toBe('2025-12-22');
    expect(dailyCutoffDay(new Date('2026-03-01T00:00:00.000Z'))).toBe('2026-02-15');
  });
});

describe('refreshCutoffDay (#596 review — the daily run vs the manual one)', () => {
  it('scopes a daily scheduled run to recent or future dates', () => {
    const cutoff = refreshCutoffDay({ data: { daily: true } });
    expect(cutoff).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(cutoff).toBe(dailyCutoffDay(new Date()));
  });

  it('asks for everything on a manual trigger — no flag, no cutoff', () => {
    // The manual POST carries no `daily` flag, so the sweep asks for every
    // title — the full sweep the scheduled run is scoped away from.
    expect(refreshCutoffDay({ data: {} })).toBeUndefined();
    expect(refreshCutoffDay({ data: { daily: false } })).toBeUndefined();
    expect(refreshCutoffDay({})).toBeUndefined();
  });
});

describe('the runs after a library scan', () => {
  const ADDED = [
    JOB_NAMES.musicMetadataRefresh,
    { added: true },
    expect.objectContaining({
      deduplication: { id: 'music-refresh-added', keepLastIfActive: true },
    }),
  ];

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.add.mockClear();
  });
  afterEach(() => void vi.useRealTimers());

  async function start() {
    const worker = await startMetadataRefresh({
      ...({ db: {}, connection: {} } as { db: MediarrDb; connection: never }),
      redis: { set: vi.fn(), get: vi.fn(async () => null) } as unknown as Redis,
      musicMetadataProvider: {} as MusicMetadataProvider,
      booksMetadataProvider: {} as BooksMetadataProvider,
      onAlbumsMatched: async () => {},
      logger: { info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    });
    const run = (result: AddedAlbumsResult) => {
      mocks.runAdded.mockResolvedValueOnce(result);
      return mocks.handlers[JOB_NAMES.musicMetadataRefresh]!({ data: { added: true } });
    };
    return { worker, run };
  }

  it('goes on at the start with what a shutdown cut off', async () => {
    const { worker } = await start();
    expect(mocks.add.mock.calls).toEqual([ADDED]);
    await worker.close();
  });

  it('leaves further albums to another run, which waits for its turn', async () => {
    const { worker, run } = await start();
    mocks.add.mockClear();
    await run('done');
    await run('interrupted');
    expect(mocks.add).not.toHaveBeenCalled();
    await run('more');
    expect(mocks.add.mock.calls).toEqual([ADDED]);
    await worker.close();
  });

  it('tries again ten minutes later when MusicBrainz gave no answer', async () => {
    const { worker, run } = await start();
    mocks.add.mockClear();
    await run('unanswered');
    expect(mocks.add).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledWith(
      JOB_NAMES.musicMetadataRefresh,
      { added: true },
      expect.anything(),
    );
    await worker.close();
  });
});
