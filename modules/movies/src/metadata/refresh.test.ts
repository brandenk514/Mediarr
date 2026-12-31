import { describe, expect, it, vi } from 'vitest';
import type { MovieMetadata } from '@mediarr/shared';
import { runMovieMetadataRefresh, toReleaseYear } from './refresh.js';
import { MovieMetadataError, type MovieMetadataProvider } from './types.js';
import type { MovieMetadataValues, MovieRefreshRow, MovieRefreshStore } from './refresh-store.js';

function meta(overrides: Partial<MovieMetadata> = {}): MovieMetadata {
  return {
    tmdbId: 603,
    title: 'The Matrix',
    overview: 'A hacker discovers reality is a simulation.',
    posterUrl: 'https://image.example/poster.jpg',
    backdropUrl: null,
    backdropPath: null,
    releaseDate: '1999-03-31',
    runtimeMinutes: 136,
    genres: ['Action', 'Sci-Fi'],
    collection: { tmdbId: 2344, name: 'Matrix Collection' },
    ...overrides,
  };
}

interface FakeState {
  movies: MovieRefreshRow[];
  collections: Array<{ id: string; tmdbId: number; name: string }>;
  updates: Array<{ movieId: string; values: MovieMetadataValues }>;
}

function fakeStore(state: Partial<FakeState> = {}): MovieRefreshStore & { state: FakeState } {
  const full: FakeState = { movies: [], collections: [], updates: [], ...state };
  let nextCol = 1;
  const store: MovieRefreshStore & { state: FakeState } = {
    state: full,
    listIdentifiedMovies: vi.fn(async () => full.movies),
    findCollectionByTmdbId: vi.fn(async (tmdbId: number) => {
      return full.collections.find((collection) => collection.tmdbId === tmdbId) ?? null;
    }),
    createCollection: vi.fn(async (row: { tmdbId: number; name: string }) => {
      const created = { id: `col-${nextCol++}`, ...row };
      full.collections.push(created);
      return created;
    }),
    updateMovieMetadata: vi.fn(async (movieId: string, _tmdbId: number, values: MovieMetadataValues) => {
      full.updates.push({ movieId, values });
      const movie = full.movies.find((entry) => entry.id === movieId);
      if (movie) Object.assign(movie, values);
      return true;
    }),
  };
  return store;
}

function movieRow(overrides: Partial<MovieRefreshRow> = {}): MovieRefreshRow {
  return {
    id: 'movie-1',
    tmdbId: 603,
    year: 1999,
    collectionId: null,
    hasFile: true,
    ...overrides,
  };
}

function fakeProvider(getMovie: MovieMetadataProvider['getMovie']): MovieMetadataProvider {
  return {
    searchMovies: vi.fn().mockResolvedValue([]),
    getMovie,
    findByImdbId: vi.fn().mockResolvedValue(null),
  };
}

describe('toReleaseYear (issue #36)', () => {
  it('extracts the year from a valid TMDB release date', () => {
    expect(toReleaseYear('1999-03-31')).toBe(1999);
    expect(toReleaseYear('2026-12-13')).toBe(2026);
  });

  it('treats invalid dates as unknown', () => {
    expect(toReleaseYear(null)).toBeNull();
    expect(toReleaseYear('')).toBeNull();
    expect(toReleaseYear('1999')).toBeNull();
    expect(toReleaseYear('1999/03/31')).toBeNull();
    // Round-trip rejects calendar-invalid dates.
    expect(toReleaseYear('1999-02-30')).toBeNull();
    expect(toReleaseYear('2026-13-01')).toBeNull();
  });
});

describe('runMovieMetadataRefresh — write-through', () => {
  it('fills overview, poster and a new collection link in one pass', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.collections).toEqual([
      { id: 'col-1', tmdbId: 2344, name: 'Matrix Collection' },
    ]);
    expect(store.state.updates).toEqual([
      {
        movieId: 'movie-1',
        values: {
          overview: 'A hacker discovers reality is a simulation.',
          posterUrl: 'https://image.example/poster.jpg',
          collectionId: 'col-1',
        },
      },
    ]);
    expect(summary).toEqual({
      moviesScanned: 1,
      moviesRefreshed: 1,
      moviesFailed: 0,
      moviesUpdated: 1,
      collectionsCreated: 1,
      moviesCollectionLinked: 1,
    });
  });

  it('stores the provider backdrop and keeps a stored one when the provider reports none (#586)', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    await runMovieMetadataRefresh(
      store,
      fakeProvider(async () => meta({ backdropPath: '/backdrop.jpg' })),
    );
    expect(store.state.updates[0]?.values.backdropPath).toBe('/backdrop.jpg');

    const second = fakeStore({ movies: [movieRow()] });
    await runMovieMetadataRefresh(
      second,
      fakeProvider(async () => meta({ backdropPath: null })),
    );
    expect(second.state.updates[0]?.values).not.toHaveProperty('backdropPath');
  });

  it('never writes a null over an existing value, and skips empty writes entirely', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(
      store,
      fakeProvider(async () =>
        meta({
          overview: null,
          posterUrl: null,
          releaseDate: null,
          collection: null,
        }),
      ),
    );

    expect(store.state.updates).toEqual([]);
    expect(summary).toEqual({
      moviesScanned: 1,
      moviesRefreshed: 1,
      moviesFailed: 0,
      moviesUpdated: 0,
      collectionsCreated: 0,
      moviesCollectionLinked: 0,
    });
  });

  it('backfills the year only when the row has none — the imported year wins', async () => {
    const noYear = fakeStore({ movies: [movieRow({ year: null })] });
    await runMovieMetadataRefresh(noYear, fakeProvider(async () => meta({ collection: null })));
    expect(noYear.state.updates[0]?.values.year).toBe(1999);

    const hasYear = fakeStore({ movies: [movieRow({ year: 1990 })] });
    await runMovieMetadataRefresh(
      hasYear,
      fakeProvider(async () =>
        meta({ overview: null, posterUrl: null, collection: null }),
      ),
    );
    // Every other value is null and the year exists — nothing to write.
    expect(hasYear.state.updates).toEqual([]);
  });

  it('follows a moved release date while the movie has no file', async () => {
    const bare = { overview: null, posterUrl: null, collection: null };
    const store = fakeStore({ movies: [movieRow({ year: 2026, hasFile: false })] });

    await runMovieMetadataRefresh(
      store,
      fakeProvider(async () => meta({ ...bare, releaseDate: '2027-03-12' })),
    );
    expect(store.state.updates).toEqual([{ movieId: 'movie-1', values: { year: 2027 } }]);

    // Unchanged or withdrawn dates write nothing.
    await runMovieMetadataRefresh(
      store,
      fakeProvider(async () => meta({ ...bare, releaseDate: '2027-05-01' })),
    );
    await runMovieMetadataRefresh(
      store,
      fakeProvider(async () => meta({ ...bare, releaseDate: null })),
    );
    expect(store.state.updates).toHaveLength(1);
  });

  it('reuses an existing collection row and counts no link change when already linked', async () => {
    const store = fakeStore({
      movies: [movieRow({ collectionId: 'col-9' })],
      collections: [{ id: 'col-9', tmdbId: 2344, name: 'Matrix Collection' }],
    });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.collections).toHaveLength(1);
    expect(store.state.updates).toEqual([
      {
        movieId: 'movie-1',
        values: {
          overview: 'A hacker discovers reality is a simulation.',
          posterUrl: 'https://image.example/poster.jpg',
        },
      },
    ]);
    expect(summary.collectionsCreated).toBe(0);
    expect(summary.moviesCollectionLinked).toBe(0);
    expect(summary.moviesUpdated).toBe(1);
  });

  it('moves a movie to a different provider-reported collection', async () => {
    const store = fakeStore({
      movies: [movieRow({ collectionId: 'col-old' })],
      collections: [{ id: 'col-old', tmdbId: 111, name: 'Old Franchise' }],
    });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.updates[0]?.values.collectionId).toBe('col-1');
    expect(summary.collectionsCreated).toBe(1);
    expect(summary.moviesCollectionLinked).toBe(1);
  });

  it('repopulates a corrected movie: cleared year and collection return from the new id', async () => {
    // #358: correcting a match nulls the old movie's year and collection;
    // the next refresh must rebuild both from the new provider id.
    const store = fakeStore({ movies: [movieRow({ year: null, collectionId: null })] });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.updates).toEqual([
      {
        movieId: 'movie-1',
        values: {
          overview: 'A hacker discovers reality is a simulation.',
          posterUrl: 'https://image.example/poster.jpg',
          year: 1999,
          collectionId: 'col-1',
        },
      },
    ]);
    expect(summary.collectionsCreated).toBe(1);
    expect(summary.moviesCollectionLinked).toBe(1);
  });
});

describe('runMovieMetadataRefresh — failure isolation', () => {
  it('counts a movie the provider no longer knows as failed, never writes it', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => null));

    expect(summary.moviesFailed).toBe(1);
    expect(summary.moviesRefreshed).toBe(0);
    expect(store.state.updates).toEqual([]);
  });

  it('keeps sweeping after one movie hits a provider error', async () => {
    const store = fakeStore({
      movies: [movieRow({ id: 'movie-1' }), movieRow({ id: 'movie-2', tmdbId: 348 })],
    });
    const getMovie = vi.fn(async (tmdbId: number) => {
      if (tmdbId === 603) throw new MovieMetadataError('rate_limited');
      return meta({ tmdbId: 348, title: 'Alien', collection: null });
    });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(getMovie));

    expect(summary.moviesFailed).toBe(1);
    expect(summary.moviesRefreshed).toBe(1);
    expect(store.state.updates.map((update) => update.movieId)).toEqual(['movie-2']);
  });

  it('fails the job loudly on anything that is not a provider error', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    await expect(
      runMovieMetadataRefresh(store, fakeProvider(async () => {
        throw new Error('bug');
      })),
    ).rejects.toThrow('bug');
  });
});

describe('runMovieMetadataRefresh — release dates (#519)', () => {
  it('asks for the configured country\'s dates on the movie lookup itself', async () => {
    // The dates ride the getMovie request (#519 review): one request per
    // movie per day, never a second one — so the country must reach the
    // provider through the lookup's options.
    const store = fakeStore({ movies: [movieRow()] });
    const getMovie = vi.fn(async () =>
      meta({
        collection: null,
        theatricalReleaseDate: '1999-03-31',
        digitalReleaseDate: '1999-08-03',
        physicalReleaseDate: '1999-09-21',
      }),
    );
    const summary = await runMovieMetadataRefresh(
      store,
      fakeProvider(getMovie),
      { releaseDateCountry: 'US' },
    );

    expect(getMovie).toHaveBeenCalledWith(603, { releaseDateCountry: 'US' });
    expect(store.state.updates[0]?.values).toMatchObject({
      theatricalReleaseDate: '1999-03-31',
      digitalReleaseDate: '1999-08-03',
      physicalReleaseDate: '1999-09-21',
    });
    expect(summary.moviesUpdated).toBe(1);
  });

  it('asks without a country when none is configured', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const getMovie = vi.fn(async () => meta({ collection: null }));
    await runMovieMetadataRefresh(store, fakeProvider(getMovie));

    expect(getMovie).toHaveBeenCalledWith(603, { releaseDateCountry: undefined });
    expect(store.state.updates[0]?.values).not.toHaveProperty('theatricalReleaseDate');
  });

  it('writes null over stored dates when the provider reports none (#519 review)', async () => {
    // Null IS an answer here: a successful run whose dates are missing
    // means TMDB does not know them or no longer does. Keeping the old
    // value would search a postponed movie on its old date, and mix two
    // countries' calendars after a country change.
    const store = fakeStore({ movies: [movieRow()] });
    const getMovie = vi.fn(async () =>
      meta({
        collection: null,
        theatricalReleaseDate: null,
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
    );
    const summary = await runMovieMetadataRefresh(
      store,
      fakeProvider(getMovie),
      { releaseDateCountry: 'DE' },
    );

    expect(getMovie).toHaveBeenCalledWith(603, { releaseDateCountry: 'DE' });
    expect(store.state.updates[0]?.values).toMatchObject({
      theatricalReleaseDate: null,
      digitalReleaseDate: null,
      physicalReleaseDate: null,
    });
    expect(summary.moviesUpdated).toBe(1);
  });

  it('leaves stored dates alone when the provider reports none at all', async () => {
    // A provider that does not track release dates omits the fields —
    // indistinguishable from "nothing to say", so the columns stay.
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(
      store,
      fakeProvider(async () => meta({ collection: null })),
      { releaseDateCountry: 'US' },
    );

    expect(summary.moviesRefreshed).toBe(1);
    expect(store.state.updates[0]?.values).not.toHaveProperty('theatricalReleaseDate');
    expect(store.state.updates[0]?.values).not.toHaveProperty('digitalReleaseDate');
    expect(store.state.updates[0]?.values).not.toHaveProperty('physicalReleaseDate');
  });

  it('isolates a provider failure like any other, keeping the stored dates (#519)', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(
      store,
      fakeProvider(async () => {
        throw new MovieMetadataError('rate_limited');
      }),
      { releaseDateCountry: 'US' },
    );

    expect(summary).toMatchObject({ moviesScanned: 1, moviesFailed: 1, moviesUpdated: 0 });
    expect(store.state.updates).toEqual([]);
  });

  it('does not count a write the store declined because the movie was re-matched', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    store.updateMovieMetadata = vi.fn(async () => false);
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    // The id the metadata was fetched for guards the write (#519).
    expect(store.updateMovieMetadata).toHaveBeenCalledWith('movie-1', 603, expect.anything());
    expect(summary).toMatchObject({
      moviesRefreshed: 1,
      moviesUpdated: 0,
      moviesCollectionLinked: 0,
    });
  });
});

describe('runMovieMetadataRefresh — the movies that a scan has just found', () => {
  const movies = ['a', 'b', 'c', 'd', 'e'].map((id, index) => movieRow({ id, tmdbId: index }));

  it('stops after three movies in a row without an answer, and says why', async () => {
    const getMovie = vi.fn().mockRejectedValue(new MovieMetadataError('upstream'));
    const summary = await runMovieMetadataRefresh(fakeStore({ movies }), fakeProvider(getMovie), {
      withoutDetails: true,
    });
    expect(getMovie).toHaveBeenCalledTimes(3);
    expect(summary).toMatchObject({ moviesScanned: 3, unansweredReason: 'upstream' });
  });

  it('says so for a single movie as well, but not when TMDB does not know it', async () => {
    const run = (reason: 'timeout' | 'invalid_response') =>
      runMovieMetadataRefresh(
        fakeStore({ movies: [movieRow()] }),
        fakeProvider(async () => Promise.reject(new MovieMetadataError(reason))),
        { withoutDetails: true },
      );
    expect((await run('timeout')).unansweredReason).toBe('timeout');
    expect(await run('invalid_response')).not.toHaveProperty('unansweredReason');
  });

  it('does not end the full run', async () => {
    const getMovie = vi.fn().mockRejectedValue(new MovieMetadataError('timeout'));
    await runMovieMetadataRefresh(fakeStore({ movies }), fakeProvider(getMovie));
    expect(getMovie).toHaveBeenCalledTimes(5);
  });
});
