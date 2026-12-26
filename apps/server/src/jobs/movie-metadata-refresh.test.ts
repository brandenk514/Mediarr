import { describe, expect, it, vi } from 'vitest';
import type { MovieMetadataProvider, MovieRefreshStore } from '@mediarr/module-movies';
import {
  MOVIE_METADATA_REFRESH_INTERVAL_MS,
  runMovieMetadataRefreshJob,
} from './movie-metadata-refresh.js';

function fakeStore(): MovieRefreshStore {
  return {
    listIdentifiedMovies: vi.fn().mockResolvedValue([]),
    findCollectionByTmdbId: vi.fn().mockResolvedValue(null),
    createCollection: vi.fn().mockResolvedValue({ id: 'col-1', tmdbId: 1, name: 'x' }),
    updateMovieMetadata: vi.fn().mockResolvedValue(undefined),
  };
}

function fakeProvider(): MovieMetadataProvider {
  return {
    searchMovies: vi.fn().mockResolvedValue([]),
    getMovie: vi.fn().mockResolvedValue(null),
  };
}

describe('runMovieMetadataRefreshJob', () => {
  it('schedules the sweep daily, like the TV refresh (#586 review)', () => {
    // The server registers the scheduler with this interval (index.ts), and
    // BullMQ runs a new scheduler's first job right away on boot — that is
    // the one post-upgrade refresh; the daily cadence keeps the backdrop
    // column filled afterwards.
    expect(MOVIE_METADATA_REFRESH_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('reports provider_not_configured without touching the store', async () => {
    const store = fakeStore();
    const result = await runMovieMetadataRefreshJob(store, null);

    expect(result).toEqual({ status: 'provider_not_configured' });
    expect(store.listIdentifiedMovies).not.toHaveBeenCalled();
  });

  it('runs the refresh and returns its summary', async () => {
    const store = fakeStore();
    const result = await runMovieMetadataRefreshJob(store, fakeProvider());

    expect(result.status).toBe('refreshed');
    if (result.status !== 'refreshed') return;
    expect(result.summary).toMatchObject({ moviesScanned: 0, moviesRefreshed: 0 });
    expect(store.listIdentifiedMovies).toHaveBeenCalledTimes(1);
  });
});