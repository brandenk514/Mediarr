import { describe, expect, it, vi } from 'vitest';
import { MovieMetadataError, type MovieMetadataProvider } from '@mediarr/module-movies';
import type { MovieMetadata } from '@mediarr/shared';
import { MovieManagementError, createMovieManagementService } from './service.js';
import type { MovieAdminRow, MovieAdminStore } from './store.js';

/** The fake carries the provider-managed columns the #358 clear touches. */
interface FakeMovieRow extends MovieAdminRow {
  year?: number | null;
  collectionId?: string | null;
  theatricalReleaseDate?: string | null;
  digitalReleaseDate?: string | null;
  physicalReleaseDate?: string | null;
}

/** The service over a fake store; without a provider unless one is given. */
function serviceOver(store: MovieAdminStore, getMovie?: MovieMetadataProvider['getMovie']) {
  return createMovieManagementService({
    store,
    metadataProvider:
      getMovie === undefined
        ? null
        : { searchMovies: async () => [], getMovie, findByImdbId: async () => null },
    settings: { getSettings: async () => ({ releaseDateCountry: 'DE' }) },
  });
}

function movieMeta(overrides: Partial<MovieMetadata> = {}): MovieMetadata {
  return {
    tmdbId: 603,
    title: 'The Remake',
    overview: null,
    posterUrl: null,
    backdropUrl: null,
    backdropPath: null,
    releaseDate: '2027-06-01',
    theatricalReleaseDate: '2027-06-01',
    digitalReleaseDate: null,
    physicalReleaseDate: null,
    runtimeMinutes: null,
    genres: [],
    collection: null,
    ...overrides,
  };
}

function fakeStore(): MovieAdminStore & { state: Map<string, FakeMovieRow> } {
  const state = new Map<string, FakeMovieRow>();
  return {
    state,
    async getMovie(id) {
      return state.get(id) ?? null;
    },
    async remove(id) {
      return state.delete(id) ? 'removed' : 'not_found';
    },
    async setMonitored(id, monitored) {
      const row = state.get(id);
      if (row === undefined) return false;
      state.set(id, { ...row, monitored });
      return true;
    },
    // Mirrors the real store's contract: conflict first (unique index), then
    // the previous-match guard, then the #358 replacement — a true re-match
    // takes the new movie's year and dates and drops the collection, a
    // first-time adoption keeps the row's own.
    async setTmdbId(id, tmdbId, previousTmdbId, match) {
      for (const [otherId, row] of state) {
        if (otherId !== id && row.tmdbId === tmdbId) {
          return { status: 'conflict' };
        }
      }
      const target = state.get(id);
      if (target === undefined || target.tmdbId !== previousTmdbId) {
        return { status: 'stale' };
      }
      const reMatched = previousTmdbId !== null && previousTmdbId !== tmdbId;
      state.set(
        id,
        reMatched
          ? { ...target, tmdbId, year: match?.year ?? null, collectionId: null, ...match?.releaseDates }
          : { ...target, tmdbId },
      );
      return { status: 'set' };
    },
  };
}

async function expectError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(MovieManagementError);
    expect((error as MovieManagementError).status).toBe(status);
    expect((error as MovieManagementError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${status} ${code}, but the call resolved`);
}

describe('setMovieMonitored', () => {
  it('toggles monitoring in both directions and echoes the pair', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    const service = serviceOver(store);

    expect(await service.setMovieMonitored('movie-1', false)).toEqual({
      movieId: 'movie-1',
      monitored: false,
    });
    expect(store.state.get('movie-1')?.monitored).toBe(false);

    expect(await service.setMovieMonitored('movie-1', true)).toEqual({
      movieId: 'movie-1',
      monitored: true,
    });
    expect(store.state.get('movie-1')?.monitored).toBe(true);
  });

  it('404s on an unknown movie', async () => {
    const service = serviceOver(fakeStore());
    await expectError(service.setMovieMonitored('movie-9', false), 404, 'movie_not_found');
  });
});

describe('identifyMovieTmdbId', () => {
  it('adopts a provider id for a title-only movie', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    const service = serviceOver(store);

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    expect(store.state.get('movie-1')?.tmdbId).toBe(603);
  });

  it('is a no-op success when the movie already carries the same id', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: 603, monitored: true });
    const service = serviceOver(store);

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    expect(store.state.get('movie-1')?.tmdbId).toBe(603);
  });

  it('replaces a wrong match directly — movies have no replace gate', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: 1396, monitored: true });
    const service = serviceOver(store);

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    expect(store.state.get('movie-1')?.tmdbId).toBe(603);
  });

  it('409 tmdb_id_conflict when another movie holds the id', async () => {
    const store = fakeStore();
    store.state.set('movie-holder', { id: 'movie-holder', tmdbId: 603, monitored: true });
    store.state.set('movie-dup', { id: 'movie-dup', tmdbId: null, monitored: true });
    const service = serviceOver(store);

    await expectError(service.identifyMovieTmdbId('movie-dup', 603), 409, 'tmdb_id_conflict');
    expect(store.state.get('movie-dup')?.tmdbId).toBeNull();
    expect(store.state.get('movie-holder')?.tmdbId).toBe(603);
  });

  it('409 tmdb_id_conflict when replacing onto an id another movie holds', async () => {
    const store = fakeStore();
    store.state.set('movie-holder', { id: 'movie-holder', tmdbId: 603, monitored: true });
    store.state.set('movie-1', { id: 'movie-1', tmdbId: 1396, monitored: true });
    const service = serviceOver(store);

    await expectError(service.identifyMovieTmdbId('movie-1', 603), 409, 'tmdb_id_conflict');
    expect(store.state.get('movie-1')?.tmdbId).toBe(1396);
  });

  it('404s on an unknown movie', async () => {
    const service = serviceOver(fakeStore());
    await expectError(service.identifyMovieTmdbId('movie-9', 603), 404, 'movie_not_found');
  });

  it('treats a concurrent same-id write as success', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    // A concurrent writer lands the same id between the read and the
    // guarded write: the write declines, the state is already right.
    store.setTmdbId = async () => {
      store.state.set('movie-1', { id: 'movie-1', tmdbId: 603, monitored: true });
      return { status: 'stale' };
    };
    const service = serviceOver(store);

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
  });

  it('classifies a concurrent different-id write as match_changed', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    store.setTmdbId = async () => {
      store.state.set('movie-1', { id: 'movie-1', tmdbId: 555, monitored: true });
      return { status: 'stale' };
    };
    const service = serviceOver(store);

    await expectError(service.identifyMovieTmdbId('movie-1', 603), 409, 'match_changed');
  });

  it('404s when the movie disappears mid-flight', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    store.setTmdbId = async () => {
      store.state.delete('movie-1');
      return { status: 'stale' };
    };
    const service = serviceOver(store);

    await expectError(service.identifyMovieTmdbId('movie-1', 603), 404, 'movie_not_found');
  });

  it('clears the year and collection left by the old match when correcting', async () => {
    const store = fakeStore();
    store.state.set('movie-1', {
      id: 'movie-1',
      tmdbId: 1396,
      monitored: true,
      year: 2004,
      collectionId: 'col-breaking',
    });
    const service = serviceOver(store);

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    expect(store.state.get('movie-1')).toMatchObject({
      tmdbId: 603,
      year: null,
      collectionId: null,
    });
  });

  it('keeps year and collection when re-identifying to the same id', async () => {
    const store = fakeStore();
    store.state.set('movie-1', {
      id: 'movie-1',
      tmdbId: 603,
      monitored: true,
      year: 1999,
      collectionId: 'col-1',
    });
    const service = serviceOver(store);

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    // The service no-ops an unchanged id, so no store write fires and the
    // existing provider-managed values are untouched (no gratuitous churn).
    expect(store.state.get('movie-1')).toMatchObject({
      tmdbId: 603,
      year: 1999,
      collectionId: 'col-1',
    });
  });

  it('keeps the file-owned year when a title-only movie adopts its first id', async () => {
    const store = fakeStore();
    store.state.set('movie-1', {
      id: 'movie-1',
      tmdbId: null,
      monitored: true,
      year: 1999,
      collectionId: null,
    });
    const service = serviceOver(store);

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    // A first-time adoption is not a re-match, so the file-owned year (#144)
    // stays and the next refresh only adds the collection/overview/poster.
    expect(store.state.get('movie-1')).toMatchObject({ tmdbId: 603, year: 1999 });
  });

  it('stores the year and release dates of the new match with the id (#519)', async () => {
    // Without them the row counts as released (no date, no year) and an
    // unreleased movie is auto-searched until the next daily refresh.
    const store = fakeStore();
    store.state.set('movie-1', {
      id: 'movie-1',
      tmdbId: 1396,
      monitored: true,
      year: 1999,
      digitalReleaseDate: '1999-08-03',
    });
    const getMovie = vi.fn(async () => movieMeta());

    await serviceOver(store, getMovie).identifyMovieTmdbId('movie-1', 603);

    expect(getMovie).toHaveBeenCalledWith(603, { releaseDateCountry: 'DE' });
    expect(store.state.get('movie-1')).toMatchObject({
      tmdbId: 603,
      year: 2027,
      theatricalReleaseDate: '2027-06-01',
      digitalReleaseDate: null,
      physicalReleaseDate: null,
    });
  });

  it.each([
    ['rate_limited', 502, 'metadata_unavailable'],
    ['timeout', 502, 'metadata_unavailable'],
    ['not_found', 404, 'tmdb_id_not_found'],
  ] as const)('keeps the old match when the lookup fails with %s (#519)', async (reason, status, code) => {
    const store = fakeStore();
    const before = { id: 'movie-1', tmdbId: 1396, monitored: true, year: 1999 };
    store.state.set('movie-1', before);
    const service = serviceOver(store, async () => {
      throw new MovieMetadataError(reason);
    });

    await expectError(service.identifyMovieTmdbId('movie-1', 603), status, code);
    expect(store.state.get('movie-1')).toEqual(before);
  });

  it('adopts a first id without a lookup', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true, year: 1999 });
    const getMovie = vi.fn(async () => movieMeta());

    await serviceOver(store, getMovie).identifyMovieTmdbId('movie-1', 603);

    expect(getMovie).not.toHaveBeenCalled();
    expect(store.state.get('movie-1')).toMatchObject({ tmdbId: 603, year: 1999 });
  });
});
