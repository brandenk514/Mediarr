import { describe, expect, it } from 'vitest';
import { createTmdbClient, type TmdbFetch, type TmdbFetchResponse } from './tmdb.js';
import { TvMetadataError } from './types.js';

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
      id: 1399,
      name: 'Game of Thrones',
      overview: 'Noble families fight.',
      poster_path: '/poster.jpg',
      first_air_date: '2011-04-17',
    },
    {
      id: 1,
      name: 'Some Show',
      overview: '',
      poster_path: null,
      first_air_date: null,
    },
  ],
};

const SERIES_BODY = {
  id: 1399,
  name: 'Game of Thrones',
  overview: 'Noble families fight.',
  poster_path: '/poster.jpg',
  backdrop_path: '/backdrop.jpg',
  first_air_date: '2011-04-17',
  status: 'Ended',
  networks: [{ name: 'HBO' }],
  seasons: [
    { season_number: 0, episode_count: 11 },
    { season_number: 1, episode_count: 10 },
  ],
};

const SEASON_BODY = {
  episodes: [
    {
      episode_number: 1,
      name: 'Winter Is Coming',
      overview: '',
      air_date: '2011-04-17',
      still_path: '/still.jpg',
    },
  ],
};

function client(overrides: Partial<Parameters<typeof createTmdbClient>[0]> = {}) {
  return createTmdbClient({
    apiKey: 'test-key',
    now: () => 1_000,
    sleep: async () => undefined,
    minRequestIntervalMs: 0,
    ...overrides,
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof TvMetadataError && error.reason === reason,
  );
}

describe('createTmdbClient — parsing', () => {
  it('maps search hits, normalizing empty strings to null', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SEARCH_BODY }]);
    const hits = await client({ fetchImpl: impl }).searchSeries('game of thrones');

    // URLSearchParams encodes spaces as '+'; both forms are valid query encoding.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/search/tv?query=game+of+thrones&page=1&api_key=test-key',
    );
    expect(hits).toEqual([
      {
        tmdbId: 1399,
        title: 'Game of Thrones',
        overview: 'Noble families fight.',
        posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
        firstAiredAt: '2011-04-17',
      },
      {
        tmdbId: 1,
        title: 'Some Show',
        overview: null,
        posterUrl: null,
        firstAiredAt: null,
      },
    ]);
  });

  it('maps series details with first network and seasons', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SERIES_BODY }]);
    const series = await client({ fetchImpl: impl }).getSeries(1399);

    // The images request rides along (#586 review): append_to_response and
    // the language filter come first, the credential is appended last.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/tv/1399?append_to_response=images&include_image_language=null&api_key=test-key',
    );
    expect(series).toEqual({
      tmdbId: 1399,
      title: 'Game of Thrones',
      overview: 'Noble families fight.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
      backdropUrl: 'https://image.tmdb.org/t/p/w500/backdrop.jpg',
      backdropPath: '/backdrop.jpg',
      firstAiredAt: '2011-04-17',
      status: 'Ended',
      network: 'HBO',
      seasons: [
        { seasonNumber: 0, episodeCount: 11 },
        { seasonNumber: 1, episodeCount: 10 },
      ],
    });
  });

  it('tolerates a series without networks or seasons', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: { id: 5, name: 'Obscure', networks: null, seasons: null } },
    ]);
    const series = await client({ fetchImpl: impl }).getSeries(5);
    expect(series?.network).toBeNull();
    expect(series?.seasons).toEqual([]);
  });

  it('prefers the best-voted textless backdrop over the titled default (#586 review)', async () => {
    // include_image_language=null returns the language-null entries — the
    // textless backdrops. The best-voted one wins over backdrop_path,
    // which can carry the title drawn into the picture.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          ...SERIES_BODY,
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
    const series = await client({ fetchImpl: impl }).getSeries(1399);
    expect(series?.backdropPath).toBe('/textless-best.jpg');
    expect(series?.backdropUrl).toBe('https://image.tmdb.org/t/p/w500/textless-best.jpg');
  });

  it('falls back to backdrop_path when no textless backdrop exists (#586 review)', async () => {
    // Every entry carries a language (titled art) or no file path — the
    // plain default stands in.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          ...SERIES_BODY,
          images: {
            backdrops: [
              { file_path: '/titled.jpg', iso_639_1: 'en', vote_count: 30, vote_average: 5.9 },
              { file_path: null, iso_639_1: null, vote_count: 99, vote_average: 6.0 },
            ],
          },
        },
      },
    ]);
    const series = await client({ fetchImpl: impl }).getSeries(1399);
    expect(series?.backdropPath).toBe('/backdrop.jpg');
    expect(series?.backdropUrl).toBe('https://image.tmdb.org/t/p/w500/backdrop.jpg');
  });

  it('breaks textless-backdrop ties deterministically (#586 review)', async () => {
    // Equal vote counts fall to vote_average, then to the path itself, so
    // repeated refreshes never flip-flop between two pictures.
    const { impl } = fakeFetch([
      {
        status: 200,
        body: {
          ...SERIES_BODY,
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
    const series = await client({ fetchImpl: impl }).getSeries(1399);
    // /c wins on vote_average; /a would win the path tie-break over /b.
    expect(series?.backdropPath).toBe('/c.jpg');
  });

  it('stamps the requested season number onto episodes', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SEASON_BODY }]);
    const episodes = await client({ fetchImpl: impl }).getSeasonEpisodes(1399, 2);

    expect(urls[0]).toContain('/tv/1399/season/2');
    expect(episodes).toEqual([
      {
        seasonNumber: 2,
        episodeNumber: 1,
        title: 'Winter Is Coming',
        overview: null,
        airDate: '2011-04-17',
        stillUrl: 'https://image.tmdb.org/t/p/w500/still.jpg',
      },
    ]);
  });
});

describe('createTmdbClient — error mapping', () => {
  const errorCases: Array<[number, string]> = [
    [401, 'unauthorized'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [500, 'upstream'],
    [503, 'upstream'],
  ];
  it.each(errorCases)('maps status %i to %s', async (status, reason) => {
    const { impl } = fakeFetch([{ status, body: {} }]);
    await expectReason(client({ fetchImpl: impl }).getSeries(1), reason);
  });

  it('maps an unparseable body and a wrong shape to invalid_response', async () => {
    const badJson = fakeFetch([{ status: 200, jsonError: true }]);
    await expectReason(client({ fetchImpl: badJson.impl }).getSeries(1), 'invalid_response');

    const badShape = fakeFetch([{ status: 200, body: { nope: true } }]);
    await expectReason(client({ fetchImpl: badShape.impl }).getSeries(1), 'invalid_response');
  });

  it('maps thrown fetch errors to timeout / unreachable', async () => {
    const timeout: TmdbFetch = async () => {
      const error = new Error('timed out') as Error & { name: string };
      error.name = 'TimeoutError';
      throw error;
    };
    await expectReason(client({ fetchImpl: timeout }).getSeries(1), 'timeout');

    const offline: TmdbFetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expectReason(client({ fetchImpl: offline }).getSeries(1), 'unreachable');
  });

  it('rejects non-integer ids before any request leaves', async () => {
    const { impl, urls } = fakeFetch([]);
    const provider = client({ fetchImpl: impl });

    await expect(provider.getSeries(1.5)).rejects.toThrow(TypeError);
    await expect(provider.getSeries(-1)).rejects.toThrow(TypeError);
    await expect(provider.getSeasonEpisodes(1399, Number.NaN)).rejects.toThrow(TypeError);
    expect(urls).toHaveLength(0);
  });

  it('sends a v3 key as the api_key query parameter, not a header', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: SERIES_BODY }]);
    await client({ fetchImpl: impl, apiKey: 'v3key123' }).getSeries(1399);

    expect(urls[0]).toContain('api_key=v3key123');
    expect(inits[0]?.headers?.authorization).toBeUndefined();
  });

  it('sends a v4 read token (JWT) as a bearer header, without the query param', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: SERIES_BODY }]);
    // Real v4 read tokens are JWTs whose first segment starts with "eyJ".
    const jwt = `eyJ${btoa('{"alg":"HS256"}')}.payload.sig`;
    await client({ fetchImpl: impl, apiKey: jwt }).getSeries(1399);

    expect(urls[0]).not.toContain('api_key');
    expect(inits[0]?.headers?.authorization).toBe(`Bearer ${jwt}`);
  });

  it('never leaks the API key or upstream body into error messages', async () => {
    const { impl } = fakeFetch([{ status: 401, body: { status_message: 'invalid key secret-key' } }]);
    await client({ fetchImpl: impl })
      .getSeries(1)
      .catch((error: unknown) => {
        expect((error as Error).message).not.toContain('secret-key');
        expect((error as Error).message).toBe('tv metadata provider failure: unauthorized');
      });
  });
});

describe('createTmdbClient — caching + throttling', () => {
  it('serves repeated lookups from cache until the TTL expires', async () => {
    let time = 0;
    const { impl, urls } = fakeFetch([
      { status: 200, body: SERIES_BODY },
      { status: 200, body: { ...SERIES_BODY, name: 'Changed' } },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => time,
      cacheTtlMs: 1_000,
      minRequestIntervalMs: 0,
    });

    const first = await provider.getSeries(1399);
    const cached = await provider.getSeries(1399);
    expect(cached).toEqual(first);
    expect(urls).toHaveLength(1);

    time = 1_001; // TTL expired
    const refreshed = await provider.getSeries(1399);
    expect(refreshed?.title).toBe('Changed');
    expect(urls).toHaveLength(2);
  });

  it('does not cache failures', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: {} },
      { status: 200, body: SERIES_BODY },
    ]);
    const provider = client({ fetchImpl: impl, minRequestIntervalMs: 0 });

    await expectReason(provider.getSeries(1399), 'upstream');
    const ok = await provider.getSeries(1399);
    expect(ok?.title).toBe('Game of Thrones');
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

    await provider.searchSeries('a');
    expect(slept).toHaveLength(0); // first request is immediate
    await provider.searchSeries('b');
    expect(slept).toEqual([250]);
  });
});

describe('createTmdbClient — identifying files (#641)', () => {
  const HIT = {
    id: 2316,
    name: 'The Office',
    original_name: 'The Office',
    first_air_date: '2005-03-24',
    origin_country: ['US'],
  };
  const MATCH = {
    tmdbId: 2316,
    title: 'The Office',
    originalTitle: 'The Office',
    firstAiredAt: '2005-03-24',
    originCountries: ['US'],
  };

  it('searches by the year of the first episode', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: { results: [HIT] } }]);
    await expect(client({ fetchImpl: impl }).findSeriesByName('The Office', 2005)).resolves.toEqual([
      MATCH,
    ]);
    const url = new URL(urls[0]!);
    expect(url.pathname).toBe('/3/search/tv');
    expect(url.searchParams.get('first_air_date_year')).toBe('2005');
  });

  it('looks an external id up in the path, and ignores what is no series', async () => {
    const { impl, urls } = fakeFetch([
      { status: 200, body: { movie_results: [], tv_results: [HIT] } },
      { status: 200, body: { movie_results: [{ id: 1 }], tv_results: [] } },
    ]);
    const provider = client({ fetchImpl: impl });
    await expect(provider.findSeriesByExternalId('tvdb', '73244')).resolves.toEqual(MATCH);
    await expect(provider.findSeriesByExternalId('imdb', 'tt0386676')).resolves.toBeNull();
    const [tvdb, imdb] = urls.map((url) => new URL(url));
    expect(tvdb!.pathname).toBe('/3/find/73244');
    expect(tvdb!.searchParams.get('external_source')).toBe('tvdb_id');
    expect(imdb!.searchParams.get('external_source')).toBe('imdb_id');
  });
});
