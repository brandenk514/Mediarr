import { describe, expect, it, vi } from 'vitest';
import { StoredDataError } from '@mediarr/db';
import type { MovieMetadata } from '@mediarr/shared';
import {
  MovieMetadataError,
  type MovieMetadataProvider,
  type MovieRefreshRow,
  type MovieRefreshStore,
} from '@mediarr/module-movies';
import type { MovieSettingsStore } from '../movie-settings/store.js';
import {
  MOVIE_METADATA_REFRESH_INTERVAL_MS,
  runMovieMetadataRefreshJob,
} from './movie-metadata-refresh.js';

function fakeStore(rows: MovieRefreshRow[] = []): MovieRefreshStore {
  return {
    listIdentifiedMovies: vi.fn().mockResolvedValue(rows),
    findCollectionByTmdbId: vi.fn().mockResolvedValue(null),
    createCollection: vi.fn().mockResolvedValue({ id: 'col-1', tmdbId: 1, name: 'x' }),
    updateMovieMetadata: vi.fn().mockResolvedValue(true),
  };
}

function fakeProvider(overrides: Partial<MovieMetadataProvider> = {}): MovieMetadataProvider {
  return {
    searchMovies: vi.fn().mockResolvedValue([]),
    getMovie: vi.fn().mockResolvedValue(null),
    findByImdbId: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

function fakeSettings(country = 'US'): MovieSettingsStore {
  return {
    getSettings: vi.fn(async () => ({ releaseDateCountry: country })),
    setReleaseDateCountry: vi.fn(),
  };
}

function movieRow(): MovieRefreshRow {
  return { id: 'movie-1', tmdbId: 603, year: 2026, collectionId: null, hasFile: false };
}

function meta(overrides: Partial<MovieMetadata> = {}): MovieMetadata {
  return {
    tmdbId: 603,
    title: 'Dune: Part Two',
    overview: null,
    posterUrl: null,
    backdropUrl: null,
    backdropPath: null,
    releaseDate: '2026-03-01',
    runtimeMinutes: null,
    genres: [],
    collection: null,
    ...overrides,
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

  it('reports provider_not_configured without touching the store or settings', async () => {
    const store = fakeStore();
    const settings = fakeSettings();
    const result = await runMovieMetadataRefreshJob(store, null, settings);

    expect(result).toEqual({ status: 'provider_not_configured' });
    expect(store.listIdentifiedMovies).not.toHaveBeenCalled();
    expect(settings.getSettings).not.toHaveBeenCalled();
  });

  it('runs the refresh and returns its summary', async () => {
    const store = fakeStore();
    const result = await runMovieMetadataRefreshJob(store, fakeProvider(), fakeSettings());

    expect(result.status).toBe('refreshed');
    if (result.status !== 'refreshed') return;
    expect(result.summary).toMatchObject({ moviesScanned: 0, moviesRefreshed: 0 });
    expect(store.listIdentifiedMovies).toHaveBeenCalledTimes(1);
  });

  it('passes the stored release-date country into the refresh (#519)', async () => {
    // The daily sweep is what fills existing movies' release dates: the
    // configured country must reach the provider through the movie lookup
    // (the dates ride that one request), and the reported dates must
    // reach the store — null included, because there a null is an answer.
    const store = fakeStore([movieRow()]);
    const getMovie = vi.fn(async () =>
      meta({
        theatricalReleaseDate: null,
        digitalReleaseDate: '2026-05-14',
        physicalReleaseDate: null,
      }),
    );
    const result = await runMovieMetadataRefreshJob(
      store,
      fakeProvider({ getMovie }),
      fakeSettings('DE'),
    );

    expect(result.status).toBe('refreshed');
    expect(getMovie).toHaveBeenCalledWith(603, { releaseDateCountry: 'DE' });
    expect(store.updateMovieMetadata).toHaveBeenCalledWith('movie-1', 603, {
      theatricalReleaseDate: null,
      digitalReleaseDate: '2026-05-14',
      physicalReleaseDate: null,
    });
  });

  it('asks only for movies without details after a scan, and for all of them otherwise', async () => {
    const store = fakeStore();
    await runMovieMetadataRefreshJob(store, fakeProvider(), fakeSettings(), {
      withoutDetails: true,
    });
    await runMovieMetadataRefreshJob(store, fakeProvider(), fakeSettings(), {});
    expect(vi.mocked(store.listIdentifiedMovies).mock.calls).toEqual([
      [{ withoutDetails: true }],
      [{ withoutDetails: false }],
    ]);
  });

  it('asks for new movies again later when TMDB gave no answer, and leaves the full run to the next day', async () => {
    const down = fakeProvider({
      getMovie: vi.fn().mockRejectedValue(new MovieMetadataError('unreachable')),
    });
    const retryLater = vi.fn(async () => {});
    const run = (provider: MovieMetadataProvider, data: { withoutDetails?: boolean }) =>
      runMovieMetadataRefreshJob(
        fakeStore([movieRow()]),
        provider,
        fakeSettings(),
        data,
        retryLater,
      );
    await run(down, {});
    await run(fakeProvider({ getMovie: vi.fn().mockResolvedValue(meta()) }), {
      withoutDetails: true,
    });
    expect(retryLater).not.toHaveBeenCalled();
    await run(down, { withoutDetails: true });
    expect(retryLater).toHaveBeenCalledTimes(1);
  });

  it('fails loudly when the stored country is corrupted (#519)', async () => {
    // A corrupted setting is data corruption, not user error — the job
    // must not silently fall back to a default and store the wrong dates.
    const settings: MovieSettingsStore = {
      getSettings: vi.fn(async () => {
        throw new StoredDataError(
          'invalid_setting.movies.release-date-country',
          'Stored movie release-date country is invalid',
        );
      }),
      setReleaseDateCountry: vi.fn(),
    };
    await expect(
      runMovieMetadataRefreshJob(fakeStore(), fakeProvider(), settings),
    ).rejects.toThrow('Stored movie release-date country is invalid');
  });
});