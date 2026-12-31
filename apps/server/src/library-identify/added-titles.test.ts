import { describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import { createTvMetadataRefreshTrigger } from '../tv-refresh/routes.js';
import { createAddedTitlesRefresh, retryAddedMovies } from './added-titles.js';

describe('createAddedTitlesRefresh', () => {
  it('asks for the new movies and albums alone, with another run after one that is running', async () => {
    const enqueueJob = vi.fn(async () => 'shared');
    const enqueueMetadataRefreshJob = vi.fn(async () => 'metadata');
    const refresh = createAddedTitlesRefresh({ enqueueJob, enqueueMetadataRefreshJob });
    const options = (id: string) => ({
      deduplication: { id, keepLastIfActive: true },
      removeOnComplete: true,
      removeOnFail: true,
    });

    expect(await refresh.movies()).toBe('shared');
    expect(await refresh.tv()).toBe('shared');
    expect(await refresh.music()).toBe('metadata');

    expect(enqueueJob.mock.calls).toEqual([
      [JOB_NAMES.movieMetadataRefresh, { withoutDetails: true }, options('movies-refresh-added')],
      [JOB_NAMES.tvMetadataRefresh, {}, options('tv-metadata-refresh')],
    ]);
    expect(enqueueMetadataRefreshJob.mock.calls).toEqual([
      [JOB_NAMES.musicMetadataRefresh, { added: true }, options('music-refresh-added')],
    ]);
  });

  it('shares the id of the TV refresh with the manual trigger, so that two never overlap', async () => {
    const enqueueJob = vi.fn(async (..._args: unknown[]) => 'job');
    await createAddedTitlesRefresh({ enqueueJob, enqueueMetadataRefreshJob: enqueueJob }).tv();
    await createTvMetadataRefreshTrigger(enqueueJob)();
    const [scan, manual] = enqueueJob.mock.calls.map(
      ([, , opts]) => (opts as { deduplication: { id: string } }).deduplication.id,
    );
    expect(scan).toBe(manual);
  });
});

describe('retryAddedMovies', () => {
  it('waits in the queue, and does not hold up the run after the next scan', async () => {
    const enqueue = vi.fn(async () => 'job');
    await retryAddedMovies(enqueue);
    expect(enqueue).toHaveBeenCalledWith(
      JOB_NAMES.movieMetadataRefresh,
      { withoutDetails: true },
      {
        deduplication: { id: 'movies-refresh-added-retry', keepLastIfActive: true },
        delay: 10 * 60 * 1000,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  });
});
