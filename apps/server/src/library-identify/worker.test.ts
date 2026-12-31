import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import type { BooksMetadataProvider } from '@mediarr/module-books';
import type { TvIdentifyProvider } from '@mediarr/module-tv';
import type { Logger } from '../lib/logger.js';
import type { FsGate } from '../media-files/fs-gate.js';
import type { LibraryIdentifyDeps, LibraryIdentifySummary } from './job.js';
import { startLibraryIdentify } from './worker.js';

const mocks = vi.hoisted(() => ({
  runLibraryIdentify: vi.fn(),
  identifyTv: vi.fn(),
  handlers: {} as Record<string, () => Promise<void>>,
}));

vi.mock('./job.js', () => ({ runLibraryIdentify: mocks.runLibraryIdentify }));
vi.mock('@mediarr/module-tv', async (original) => ({
  ...(await original<object>()),
  createTvIdentifier: () => mocks.identifyTv,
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

describe('the metadata refresh after new series (#641)', () => {
  const keys = new Set<string>();
  const redis = {
    set: async (key: string) => keys.add(key),
    exists: async (key: string) => Number(keys.has(key)),
    del: async (key: string) => keys.delete(key),
  } as unknown as Redis;
  const onSeriesCreated = vi.fn(async () => undefined);

  beforeEach(() => {
    keys.clear();
    onSeriesCreated.mockClear();
    mocks.identifyTv.mockResolvedValue({ outcome: 'linked', created: true });
  });

  const start = () =>
    startLibraryIdentify({
      db: {} as MediarrDb,
      redis,
      connection: {} as never,
      gate: {} as FsGate,
      metadataProvider: null,
      tvMetadataProvider: {} as TvIdentifyProvider,
      booksMetadataProvider: {} as BooksMetadataProvider,
      onSeriesCreated,
      onFinished: async () => {},
      logger: { info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    });

  async function runJob(options: {
    creates: boolean;
    endedReason?: LibraryIdentifySummary['endedReason'];
    during?: () => void;
  }) {
    mocks.runLibraryIdentify.mockImplementationOnce(async ({ tvIdentify }: LibraryIdentifyDeps) => {
      if (options.creates) await tvIdentify({} as never);
      options.during?.();
      return { endedReason: options.endedReason };
    });
    for (const handler of Object.values(mocks.handlers)) await handler();
  }

  it('starts once, after a run that finished', async () => {
    const worker = await start();
    await runJob({ creates: false });
    expect(onSeriesCreated).not.toHaveBeenCalled();
    await runJob({ creates: true });
    await runJob({ creates: false });
    expect(onSeriesCreated).toHaveBeenCalledTimes(1);
    await worker.close();
  });

  it('waits for the next run when TMDB ended this one', async () => {
    const worker = await start();
    await runJob({ creates: true, endedReason: 'unreachable' });
    expect(onSeriesCreated).not.toHaveBeenCalled();
    await runJob({ creates: false });
    expect(onSeriesCreated).toHaveBeenCalledTimes(1);
    await worker.close();
  });

  it('waits for the next start when a shutdown cut the run short', async () => {
    const worker = await start();
    await runJob({ creates: true, during: () => void worker.close() });
    expect(onSeriesCreated).not.toHaveBeenCalled();
    const next = await start();
    await runJob({ creates: false });
    expect(onSeriesCreated).toHaveBeenCalledTimes(1);
    await next.close();
  });
});
