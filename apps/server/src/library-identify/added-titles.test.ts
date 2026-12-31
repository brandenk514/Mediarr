import { describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import { createAddedTitlesRefresh } from './added-titles.js';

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
      [JOB_NAMES.tvMetadataRefresh, {}, options('tv-refresh-added')],
    ]);
    expect(enqueueMetadataRefreshJob.mock.calls).toEqual([
      [JOB_NAMES.musicMetadataRefresh, { added: true }, options('music-refresh-added')],
    ]);
  });
});
