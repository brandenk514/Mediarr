import { describe, expect, it } from 'vitest';
import { createTmdbMovieClient, type TmdbFetch, type TmdbFetchResponse } from './tmdb.js';
import { MovieMetadataError } from './types.js';

interface FakeResponseSpec {
  status: number;
  body?: unknown;
  /** Simulate an unparseable body. */
  jsonError?: boolean;
}

function fakeFetch(specs: FakeResponseSpec[]): {
  impl: TmdbFetch;
  urls: string[];
  inits: Array<{ headers?: Record<string, string> } | undefined>;
} {
  const urls: string[] = [];
  const inits: Array<{ headers?: Record<string, string> } | undefined> = [];
  let call = 0;
  const impl: TmdbFetch = async (url, init) => {
    urls.push(url);
    inits.push(init);
    const spec = specs[Math.min(call, specs.length - 1)] ?? { status: 200, body: {} };
    call += 1;
    return {
      status: spec.status,
      json: async () => {
        if (spec.jsonError) throw new SyntaxError('not json');
        return spec.body;
      },
    } satisfies TmdbFetchResponse;
  };
  return { impl, urls, inits };
}

const SEARCH_BODY = {
  results: [
    {
      id: 603,
      title: 'The Matrix',
      overview: 'A hacker discovers reality.',
      poster_path: '/poster.jpg',
      release_date: '1999-03-31',
    },
    {
      id: 1,
      title: 'Some Movie',
      overview: '',
      poster_path: null,
      release_date: null,
    },
  ],
};

const MOVIE_BODY = {
  id: 603,
  title: 'The Matrix',
  overview: 'A hacker discovers reality.',
  poster_path: '/poster.jpg',
  backdrop_path: '/backdrop.jpg',
  release_date: '1999-03-31',
  runtime: 136,
  genres: [
    { id: 28, name: 'Action' },
    { id: 878, name: 'Science Fiction' },
  ],
  belongs_to_collection: { id: 2344, name: 'The Matrix Collection' },
};

function client(overrides: Partial<Parameters<typeof createTmdbMovieClient>[0]> = {}) {
  return createTmdbMovieClient({
    apiKey: 'test-key',
    now: () => 1_000,
    sleep: async () => undefined,
    minRequestIntervalMs: 0,
    ...overrides,
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof MovieMetadataError && error.reason === reason,
  );
}

describe('createTmdbMovieClient — parsing', () => {
  it('maps search hits, normalizing empty strings to null', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SEARCH_BODY }]);
    const hits = await client({ fetchImpl: impl }).searchMovies('the matrix');

    // URLSearchParams encodes spaces as '+'; both forms are valid query encoding.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/search/movie?query=the+matrix&page=1&api_key=test-key',
    );
    expect(hits).toEqual([
      {
        tmdbId: 603,
        title: 'The Matrix',
        originalTitle: null,
        overview: 'A hacker discovers reality.',
        posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
        releaseDate: '1999-03-31',
      },
      {
        tmdbId: 1,
        title: 'Some Movie',
        originalTitle: null,
        overview: null,
        posterUrl: null,
        releaseDate: null,
      },
    ]);
  });

  it('maps the original-language title of a search hit (#687 review)', async () => {
    // A search answered in one language names a movie in another — the
    // original title rides the hit so identification can compare it.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          results: [
            {
              id: 1949,
              title: 'Le Fabuleux Destin dAmélie Poulain',
              original_title: 'Amélie',
              overview: null,
              poster_path: null,
              release_date: '2001-04-25',
            },
          ],
        },
      },
    ]);
    const hits = await client({ fetchImpl: impl }).searchMovies('amelie');
    expect(hits[0]).toMatchObject({ tmdbId: 1949, originalTitle: 'Amélie' });
  });

  it('maps movie details with runtime, genres and collection', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: MOVIE_BODY }]);
    const movie = await client({ fetchImpl: impl }).getMovie(603);

    // The images request rides along (#586 review): append_to_response and
    // the language filter come first, the credential is appended last.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/movie/603?append_to_response=images&include_image_language=null&api_key=test-key',
    );
    expect(movie).toEqual({
      tmdbId: 603,
      title: 'The Matrix',
      overview: 'A hacker discovers reality.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
      backdropUrl: 'https://image.tmdb.org/t/p/w500/backdrop.jpg',
      backdropPath: '/backdrop.jpg',
      releaseDate: '1999-03-31',
      runtimeMinutes: 136,
      genres: ['Action', 'Science Fiction'],
      collection: { tmdbId: 2344, name: 'The Matrix Collection' },
    });
  });

  it('tolerates a movie without runtime, genres or collection', async () => {
    const { impl } = fakeFetch([
      {
        status: 200,
        body: { id: 5, title: 'Obscure', runtime: null, genres: null, belongs_to_collection: null },
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(5);
    expect(movie?.runtimeMinutes).toBeNull();
    expect(movie?.genres).toEqual([]);
    expect(movie?.collection).toBeNull();
  });

  it('prefers the best-voted textless backdrop over the titled default (#586 review)', async () => {
    // include_image_language=null returns the language-null entries — the
    // textless backdrops. The best-voted one wins over backdrop_path,
    // which can carry the title drawn into the picture.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          ...MOVIE_BODY,
          images: {
            backdrops: [
              // Titled art — high votes but not textless; ignored.
              { file_path: '/titled.jpg', iso_639_1: 'en', vote_count: 30, vote_average: 5.9 },
              // Textless but less voted; loses to the better one.
              { file_path: '/textless-low.jpg', iso_639_1: null, vote_count: 1, vote_average: 5.0 },
              // The winner.
              { file_path: '/textless-best.jpg', iso_639_1: null, vote_count: 12, vote_average: 5.5 },
              // No file path; skipped even with the most votes.
              { file_path: null, iso_639_1: null, vote_count: 99, vote_average: 6.0 },
            ],
          },
        },
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(603);
    expect(movie?.backdropPath).toBe('/textless-best.jpg');
    expect(movie?.backdropUrl).toBe('https://image.tmdb.org/t/p/w500/textless-best.jpg');
  });

  it('falls back to backdrop_path when no textless backdrop exists (#586 review)', async () => {
    // Every entry carries a language (titled art) or no file path — the
    // plain default stands in.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          ...MOVIE_BODY,
          images: {
            backdrops: [
              { file_path: '/titled.jpg', iso_639_1: 'en', vote_count: 30, vote_average: 5.9 },
              { file_path: null, iso_639_1: null, vote_count: 99, vote_average: 6.0 },
            ],
          },
        },
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(603);
    expect(movie?.backdropPath).toBe('/backdrop.jpg');
    expect(movie?.backdropUrl).toBe('https://image.tmdb.org/t/p/w500/backdrop.jpg');
  });

  it('breaks textless-backdrop ties deterministically (#586 review)', async () => {
    // Equal vote counts fall to vote_average, then to the path itself, so
    // repeated refreshes never flip-flop between two pictures.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          ...MOVIE_BODY,
          images: {
            backdrops: [
              { file_path: '/b.jpg', iso_639_1: null, vote_count: 4, vote_average: 5.0 },
              { file_path: '/a.jpg', iso_639_1: null, vote_count: 4, vote_average: 5.0 },
              { file_path: '/c.jpg', iso_639_1: null, vote_count: 4, vote_average: 5.2 },
            ],
          },
        },
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(603);
    // /c wins on vote_average; /a would win the path tie-break over /b.
    expect(movie?.backdropPath).toBe('/c.jpg');
  });
});

describe('createTmdbMovieClient — the IMDb cross-reference (#687 review)', () => {
  const FIND_BODY = {
    movie_results: [{ id: 603, title: 'The Matrix', release_date: '1999-03-31' }],
  };

  it('asks /3/find/{external_id}?external_source=imdb_id — the id is a path segment', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: FIND_BODY }]);
    const match = await client({ fetchImpl: impl }).findByImdbId('tt0133093');

    // The query form — /3/find?external_id=…&external_source=imdb_id —
    // answers 404, and the whole IMDb step of identification failed on
    // every file (#687 review). The id is the path segment; only the
    // source is a query parameter.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/find/tt0133093?external_source=imdb_id&api_key=test-key',
    );
    expect(match).toEqual({ tmdbId: 603, title: 'The Matrix', year: 1999 });
  });

  it('answers null when the cross-reference knows no movie', async () => {
    const { impl } = fakeFetch([{ status: 200, body: { movie_results: [] } }]);
    expect(await client({ fetchImpl: impl }).findByImdbId('tt0133093')).toBeNull();
  });

  it('rejects a malformed IMDb id before any request leaves', async () => {
    // The same shape the names and NFO rules parse with — one pattern,
    // three readers (#687 review): a shape this rejects is never sent.
    const { impl, urls } = fakeFetch([]);
    const provider = client({ fetchImpl: impl });

    await expect(provider.findByImdbId('133093')).rejects.toThrow(TypeError);
    await expect(provider.findByImdbId('tt')).rejects.toThrow(TypeError);
    expect(urls).toHaveLength(0);
  });
});

describe('createTmdbMovieClient — error mapping', () => {
  const errorCases: Array<[number, string]> = [
    [401, 'unauthorized'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [500, 'upstream'],
    [503, 'upstream'],
  ];
  it.each(errorCases)('maps status %i to %s', async (status, reason) => {
    const { impl } = fakeFetch([{ status, body: {} }]);
    await expectReason(client({ fetchImpl: impl }).getMovie(1), reason);
  });

  it('maps an unparseable body and a wrong shape to invalid_response', async () => {
    const badJson = fakeFetch([{ status: 200, jsonError: true }]);
    await expectReason(client({ fetchImpl: badJson.impl }).getMovie(1), 'invalid_response');

    const badShape = fakeFetch([{ status: 200, body: { nope: true } }]);
    await expectReason(client({ fetchImpl: badShape.impl }).getMovie(1), 'invalid_response');
  });

  it('maps thrown fetch errors to timeout / unreachable', async () => {
    const timeout: TmdbFetch = async () => {
      const error = new Error('timed out') as Error & { name: string };
      error.name = 'TimeoutError';
      throw error;
    };
    await expectReason(client({ fetchImpl: timeout }).getMovie(1), 'timeout');

    const offline: TmdbFetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expectReason(client({ fetchImpl: offline }).getMovie(1), 'unreachable');
  });

  it('rejects non-integer ids before any request leaves', async () => {
    const { impl, urls } = fakeFetch([]);
    const provider = client({ fetchImpl: impl });

    await expect(provider.getMovie(1.5)).rejects.toThrow(TypeError);
    await expect(provider.getMovie(-1)).rejects.toThrow(TypeError);
    await expect(provider.getMovie(Number.NaN)).rejects.toThrow(TypeError);
    expect(urls).toHaveLength(0);
  });

  it('sends a v3 key as the api_key query parameter, not a header', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: MOVIE_BODY }]);
    await client({ fetchImpl: impl, apiKey: 'v3key123' }).getMovie(603);

    expect(urls[0]).toContain('api_key=v3key123');
    expect(inits[0]?.headers?.authorization).toBeUndefined();
  });

  it('sends a v4 read token (JWT) as a bearer header, without the query param', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: MOVIE_BODY }]);
    // Real v4 read tokens are JWTs whose first segment starts with "eyJ".
    const jwt = `eyJ${btoa('{"alg":"HS256"}')}.payload.sig`;
    await client({ fetchImpl: impl, apiKey: jwt }).getMovie(603);

    expect(urls[0]).not.toContain('api_key');
    expect(inits[0]?.headers?.authorization).toBe(`Bearer ${jwt}`);
  });

  it('never leaks the API key or upstream body into error messages', async () => {
    const { impl } = fakeFetch([{ status: 401, body: { status_message: 'invalid key secret-key' } }]);
    await client({ fetchImpl: impl })
      .getMovie(1)
      .catch((error: unknown) => {
        expect((error as Error).message).not.toContain('secret-key');
        expect((error as Error).message).toBe('movie metadata provider failure: unauthorized');
      });
  });
});

describe('createTmdbMovieClient — caching + throttling', () => {
  it('serves repeated lookups from cache until the TTL expires', async () => {
    let time = 0;
    const { impl, urls } = fakeFetch([
      { status: 200, body: MOVIE_BODY },
      { status: 200, body: { ...MOVIE_BODY, title: 'Changed' } },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => time,
      cacheTtlMs: 1_000,
      minRequestIntervalMs: 0,
    });

    const first = await provider.getMovie(603);
    const cached = await provider.getMovie(603);
    expect(cached).toEqual(first);
    expect(urls).toHaveLength(1);

    time = 1_001; // TTL expired
    const refreshed = await provider.getMovie(603);
    expect(refreshed?.title).toBe('Changed');
    expect(urls).toHaveLength(2);
  });

  it('does not cache failures', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: {} },
      { status: 200, body: MOVIE_BODY },
    ]);
    const provider = client({ fetchImpl: impl, minRequestIntervalMs: 0 });

    await expectReason(provider.getMovie(603), 'upstream');
    const ok = await provider.getMovie(603);
    expect(ok?.title).toBe('The Matrix');
    expect(urls).toHaveLength(2);
  });

  it('throttles requests to the minimum interval', async () => {
    let time = 0;
    const slept: number[] = [];
    const { impl } = fakeFetch([
      { status: 200, body: SEARCH_BODY },
      { status: 200, body: SEARCH_BODY },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => time,
      minRequestIntervalMs: 250,
      sleep: async (ms) => {
        slept.push(ms);
        time += ms;
      },
    });

    await provider.searchMovies('a');
    expect(slept).toHaveLength(0); // first request is immediate
    await provider.searchMovies('b');
    expect(slept).toEqual([250]);
  });
});

describe('createTmdbMovieClient — per-country release dates (#519)', () => {
  // The release dates ride the movie lookup (#519 review): one request
  // per movie, never a second one — the appended body nests the
  // /movie/{id}/release_dates shape under release_dates.
  const withReleaseDates = (results: unknown[]) => ({
    ...MOVIE_BODY,
    release_dates: { results },
  });

  it('asks for release_dates on the movie request when a country is given', async () => {
    const { impl, urls } = fakeFetch([
      { status: 200, body: withReleaseDates([{ iso_3166_1: 'US', release_dates: [] }]) },
    ]);
    await client({ fetchImpl: impl }).getMovie(603, { releaseDateCountry: 'US' });

    // The URL API encodes the comma-separated append list as %2C.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/movie/603?append_to_response=images%2Crelease_dates&include_image_language=null&api_key=test-key',
    );
  });

  it('maps the earliest cinema/digital/physical dates of the requested country', async () => {
    const { impl } = fakeFetch([
      {
        status: 200,
        body: withReleaseDates([
          // Another country with an EARLIER date: never consulted for the
          // requested one — including it would move the cinema date.
          {
            iso_3166_1: 'GB',
            release_dates: [{ release_date: '1999-01-15T00:00:00.000Z', type: 3 }],
          },
          {
            iso_3166_1: 'US',
            release_dates: [
              // The premiere stands aside while theatrical (types 2 and 3)
              // exists — it is often a festival screening, and here it is
              // not even the earliest.
              { release_date: '1999-04-06T00:00:00.000Z', type: 1 },
              { release_date: '1999-03-31', type: 2 },
              { release_date: '1999-03-31T00:00:00.000Z', type: 3 },
              // Digital: the earliest of several entries.
              { release_date: '2010-01-05T00:00:00.000Z', note: 'Prime Video', type: 4 },
              { release_date: '1999-08-03T00:00:00.000Z', type: 4 },
              // Physical.
              { release_date: '1999-09-21T00:00:00.000Z', type: 5 },
              // Never mapped: TV, missing dates, calendar-invalid dates and a
              // missing type — all unknown, never a wrong day.
              { release_date: '1999-10-01T00:00:00.000Z', type: 6 },
              { release_date: null, type: 3 },
              { release_date: 'not-a-date', type: 3 },
              { release_date: '1999-02-30T00:00:00.000Z', type: 3 },
              { release_date: '1999-06-01T00:00:00.000Z' },
            ],
          },
        ]),
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(603, { releaseDateCountry: 'US' });

    expect(movie).toMatchObject({
      theatricalReleaseDate: '1999-03-31',
      digitalReleaseDate: '1999-08-03',
      physicalReleaseDate: '1999-09-21',
    });
  });

  it('never counts a festival premiere over the theatrical dates (#519 review)', async () => {
    // A premiere months before the cinemas must not start the 90-day
    // window early: the search would run while the movie is still in
    // cinemas. Types 2 and 3 win whenever the country has them.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: withReleaseDates([
          {
            iso_3166_1: 'US',
            release_dates: [
              { release_date: '1999-02-10T00:00:00.000Z', type: 1 },
              { release_date: '1999-03-31T00:00:00.000Z', type: 3 },
            ],
          },
        ]),
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(603, { releaseDateCountry: 'US' });

    expect(movie?.theatricalReleaseDate).toBe('1999-03-31');
  });

  it('falls back to the premiere only when the country has no theatrical dates', async () => {
    // No type 2/3 at all: the premiere is the only cinema evidence TMDB
    // has, so it stands in — earlier than nothing, never guessed past it.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: withReleaseDates([
          {
            iso_3166_1: 'US',
            release_dates: [
              { release_date: '2026-02-10T00:00:00.000Z', type: 1 },
              { release_date: '2026-02-14T00:00:00.000Z', type: 1 },
              { release_date: '2026-05-14T00:00:00.000Z', type: 4 },
            ],
          },
        ]),
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(603, { releaseDateCountry: 'US' });

    expect(movie).toMatchObject({
      theatricalReleaseDate: '2026-02-10',
      digitalReleaseDate: '2026-05-14',
      physicalReleaseDate: null,
    });
  });

  it('answers all-null for a country TMDB has no dates for', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: withReleaseDates([{ iso_3166_1: 'US', release_dates: [] }]) },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(603, { releaseDateCountry: 'DE' });
    expect(movie).toMatchObject({
      theatricalReleaseDate: null,
      digitalReleaseDate: null,
      physicalReleaseDate: null,
    });
  });

  it('carries no release-date fields when no country is asked for', async () => {
    // The fields stay absent — the refresh and the add flow read their
    // presence as "the provider reported dates", and callers that do not
    // ask must never carry them (the exact-shape tests above pin it too).
    const { impl } = fakeFetch([{ status: 200, body: MOVIE_BODY }]);
    const movie = await client({ fetchImpl: impl }).getMovie(603);
    expect(movie).not.toHaveProperty('theatricalReleaseDate');
    expect(movie).not.toHaveProperty('digitalReleaseDate');
    expect(movie).not.toHaveProperty('physicalReleaseDate');
  });

  it('maps provider failures to MovieMetadataError like every other call', async () => {
    const { impl } = fakeFetch([{ status: 404 }]);
    await expectReason(
      client({ fetchImpl: impl }).getMovie(603, { releaseDateCountry: 'US' }),
      'not_found',
    );
  });
});