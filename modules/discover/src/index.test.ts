import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@mediarr/module-api';
import { BooksMetadataError } from '@mediarr/module-books';
import { MusicMetadataError } from '@mediarr/module-music';
import {
  DEFAULT_DISCOVER_SETTINGS,
  type DiscoverPageDto,
  type DiscoverSettings,
} from '@mediarr/shared';
import { createTmdbTransport } from '@mediarr/tmdb';
import type { LibraryStatusStore } from './library-status.js';
import { createDiscoverModule, type DiscoverModuleOptions } from './index.js';
import type { WorkStatusStore } from './work-status.js';
import type { Work, WorkCatalog, WorkCatalogs } from './works.js';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const NOW = new Date('2026-12-29T12:00:00Z');
const API_KEY = 'secret-key';
const MOVIE = {
  id: 603,
  title: 'The Matrix',
  overview: 'A hacker discovers reality.',
  poster_path: '/poster.jpg',
  backdrop_path: '/backdrop.jpg',
  release_date: '1999-03-31',
  vote_average: 8.2,
  vote_count: 25_000,
  adult: false,
};
const SERIES = { id: 1396, name: 'Breaking Bad', first_air_date: '2008-01-20', vote_count: 0 };

const pageWith = (...results: unknown[]) => ({ page: 1, total_pages: 9000, results });

type Answers = Record<string, unknown>;

/** Mounts the module on the real transport; `answers` has TMDB's answer for each path. */
async function start(answers: Answers | null, options: DiscoverModuleOptions = {}) {
  const requests: URL[] = [];
  const logged = vi.fn();
  const statusStore: LibraryStatusStore = { statuses: vi.fn(async () => new Map()) };
  const mod = createDiscoverModule({
    transport:
      answers === null
        ? undefined
        : createTmdbTransport({
            apiKey: API_KEY,
            minRequestIntervalMs: 0,
            fetchImpl: async (address) => {
              const url = new URL(address);
              requests.push(url);
              const answer = answers[url.pathname.replace('/3/', '')];
              if (answer instanceof Error) throw answer;
              if (typeof answer === 'number') {
                return { status: answer, json: async () => ({ status_message: 'upstream words' }) };
              }
              return { status: answer === undefined ? 404 : 200, json: async () => answer };
            },
          }),
    statusStore,
    now: () => NOW,
    ...options,
  });
  const app = express();
  app.use(
    mod.createRouter({
      db: undefined as never,
      logger: { info: logged, warn: logged, error: logged },
      enqueueJob: async () => '',
    } as ModuleContext),
  );
  app.use((_error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    requests,
    logged,
    statusStore,
    async get(path: string) {
      const res = await fetch(`${base}${path}`);
      // The tests check the bodies themselves; the DTOs are parsed by the module.
      return { status: res.status, body: (await res.json()) as DiscoverPageDto };
    },
  };
}

const ROUTES = [
  '/trending',
  '/upcoming',
  '/browse?type=movie',
  '/search?q=matrix',
  '/genres',
  '/services?type=movie',
  '/ratings',
  '/keywords?q=heist',
  '/studios/3',
  '/titles/movie/603',
  '/titles/movie/603/credits',
  '/titles/series/1396/seasons/1',
  '/people/6384',
  '/collections/2344',
];

describe('failures', () => {
  it.each(ROUTES)('%s answers 503 without a TMDB key', async (route) => {
    const { get } = await start(null);
    expect(await get(route)).toEqual({ status: 503, body: { error: 'provider_not_configured' } });
  });

  it.each([
    [429, 429, 'rate_limited'],
    [401, 502, 'unauthorized'],
    [500, 502, 'upstream'],
    [new Error(`connect failed: ?api_key=${API_KEY}`), 502, 'unreachable'],
    [{ results: 'not a list' }, 502, 'invalid_response'],
  ])('answers %s from TMDB with a reason code alone', async (upstream, status, error) => {
    const { get, logged } = await start({ 'trending/all/week': upstream });
    expect(await get('/trending')).toEqual({ status, body: { error } });
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    '/trending?page=0',
    '/trending?page=501',
    '/trending?page=x',
    '/trending?type=person',
    '/upcoming?type=tv',
    '/browse',
    '/browse?type=movie&genre=1,2',
    '/browse?type=movie&genre=-1',
    '/browse?type=movie&genre=',
    '/browse?type=movie&genre=12&genre=18',
    '/browse?type=movie&from=2020-02-30',
    '/browse?type=movie&from=2020',
    '/browse?type=movie&from=2021-01-01&to=2020-01-01',
    '/browse?type=movie&language=english',
    '/browse?type=movie&minRuntime=-5',
    '/browse?type=movie&minRuntime=120&maxRuntime=90',
    '/browse?type=movie&minScore=11',
    '/browse?type=movie&minScore=8&maxScore=7',
    '/browse?type=movie&minVotes=1.5',
    '/browse?type=movie&keywords=1,,2',
    '/browse?type=movie&withoutKeywords=a',
    '/browse?type=movie&studio=0',
    '/browse?type=movie&service=netflix',
    '/browse?type=movie&sort=revenue.desc',
    '/browse?type=series&status=cancelled',
    // Each goes with the other type only.
    '/browse?type=movie&status=ended',
    '/browse?type=movie&network=49',
    '/browse?type=series&rating=PG',
    '/services',
    '/keywords',
    '/studios?q=%20',
    '/studios/abc',
    '/networks/0',
    '/search',
    '/search?q=%20',
    `/search?q=${'x'.repeat(101)}`,
    '/titles/person/1',
    '/titles/movie/abc',
    '/titles/movie/0',
    '/titles/person/1/credits',
    '/titles/series/1396/seasons/x',
    '/titles/series/1396/seasons/-1',
    '/titles/series/1396/seasons/%20',
    '/people/abc',
    '/people/0',
    '/collections/2147483648',
  ])('refuses %s without asking TMDB', async (route) => {
    const { get, requests } = await start({});
    expect(await get(route)).toEqual({ status: 400, body: { error: 'invalid_query' } });
    expect(requests).toHaveLength(0);
  });
});

describe('lists', () => {
  it('serves movies and series together, without people, adult titles and broken entries', async () => {
    const { get } = await start({
      'trending/all/week': pageWith(
        { ...MOVIE, media_type: 'movie' },
        { ...SERIES, media_type: 'tv' },
        { id: 1, name: 'Someone', media_type: 'person' },
        { ...MOVIE, id: 2, media_type: 'movie', adult: true },
        { ...MOVIE, id: 3, media_type: 'movie', title: ' ' },
        { ...MOVIE, id: 'four', media_type: 'movie' },
      ),
    });
    expect((await get('/trending')).body).toEqual({
      page: 1,
      totalPages: 500,
      titles: [
        {
          type: 'movie',
          tmdbId: 603,
          title: 'The Matrix',
          overview: 'A hacker discovers reality.',
          posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
          backdropUrl: 'https://image.tmdb.org/t/p/w780/backdrop.jpg',
          backdropUrlLarge: 'https://image.tmdb.org/t/p/w1280/backdrop.jpg',
          releaseDate: '1999-03-31',
          score: 8.2,
          status: 'not_in_library',
          libraryId: null,
        },
        {
          type: 'series',
          tmdbId: 1396,
          title: 'Breaking Bad',
          overview: null,
          posterUrl: null,
          backdropUrl: null,
          backdropUrlLarge: null,
          releaseDate: '2008-01-20',
          score: null,
          status: 'not_in_library',
          libraryId: null,
        },
      ],
    });
  });

  it('adds the library status with one lookup for each type', async () => {
    const statuses = vi.fn<LibraryStatusStore['statuses']>(async (type) =>
      // The same number is another title in the other type.
      type === 'movie' ? new Map([[603, { libraryId: 'm1', status: 'available' }]]) : new Map(),
    );
    const { get } = await start(
      {
        'search/multi': pageWith(
          { ...MOVIE, media_type: 'movie' },
          { ...MOVIE, id: 604, media_type: 'movie' },
          { ...SERIES, id: 603, media_type: 'tv' },
        ),
      },
      { statusStore: { statuses } },
    );
    const { body } = await get('/search?q=%20matrix%20');
    expect(body.titles.map((t) => [t.status, t.libraryId])).toEqual([
      ['available', 'm1'],
      ['not_in_library', null],
      ['not_in_library', null],
    ]);
    expect(statuses.mock.calls).toEqual([
      ['movie', [603, 604], NOW],
      ['series', [603], NOW],
    ]);
  });

  it('sends a search as a parameter, and asks for no adult titles', async () => {
    const { get, requests } = await start({ 'search/multi': pageWith() });
    await get(`/search?q=${encodeURIComponent('../a&api_key=b')}&page=2`);
    expect(requests[0]!.pathname).toBe('/3/search/multi');
    expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
      query: '../a&api_key=b',
      include_adult: 'false',
      page: '2',
      api_key: API_KEY,
    });
  });

  it('browses a genre by popularity', async () => {
    const { get, requests } = await start({ 'discover/tv': pageWith(SERIES) });
    expect((await get('/browse?type=series&genre=18&page=3')).body.titles).toHaveLength(1);
    expect(Object.fromEntries(requests[0]!.searchParams)).toMatchObject({
      with_genres: '18',
      sort_by: 'popularity.desc',
      include_adult: 'false',
      page: '3',
    });
  });

  it('lists what comes out in the next 90 days, soonest first', async () => {
    const { get, requests } = await start({
      'discover/movie': pageWith(
        { ...MOVIE, id: 1, release_date: '2027-02-06' },
        { ...MOVIE, id: 2, release_date: '2027-01-15' },
      ),
      'discover/tv': { ...pageWith({ ...SERIES, id: 3, first_air_date: '2027-01-20' }), total_pages: 2 },
    });
    const { body } = await get('/upcoming');
    expect(body.titles.map((t) => t.tmdbId)).toEqual([2, 3, 1]);
    expect(body.totalPages).toBe(500);
    const query = (path: string) =>
      Object.fromEntries(requests.find((url) => url.pathname.endsWith(path))!.searchParams);
    expect(query('/discover/movie')).toMatchObject({
      'release_date.gte': '2026-12-30',
      'release_date.lte': '2027-03-29',
      region: 'US',
      with_release_type: '3|2|4',
    });
    expect(query('/discover/tv')).toMatchObject({
      'first_air_date.gte': '2026-12-30',
      'first_air_date.lte': '2027-03-29',
    });
  });
});

describe('filters (#523)', () => {
  const RATINGS = {
    certifications: {
      US: [
        { certification: 'R', meaning: '', order: 4 },
        { certification: 'PG', meaning: '', order: 2 },
      ],
      DE: [{ certification: '12', meaning: '', order: 3 }],
    },
  };
  const SETTINGS = {
    settings: async () => ({
      ...DEFAULT_DISCOVER_SETTINGS, releaseRegion: 'DE', streamingRegion: 'GB', languages: ['da', 'en'],
    }),
  };

  /** What is asked of TMDB, without what every request has. */
  async function asked(query: string, options: DiscoverModuleOptions = {}) {
    const { get, requests } = await start(
      {
        'discover/movie': { ...pageWith(MOVIE), total_results: 41 },
        'discover/tv': pageWith(SERIES),
        'certification/movie/list': RATINGS,
      },
      options,
    );
    const { status, body } = await get(`/browse?${query}`);
    expect(status).toBe(200);
    const { api_key, include_adult, page, ...rest } = Object.fromEntries(requests.at(-1)!.searchParams);
    expect({ api_key, include_adult, page }).toEqual({ api_key: API_KEY, include_adult: 'false', page: '1' });
    return { rest, body };
  }

  it('sends all of them together, with the regions of the settings', async () => {
    const { rest, body } = await asked(
      'type=movie&genre=12&from=1990-01-01&to=1999-12-31&language=ko&minRuntime=60&maxRuntime=120' +
        '&minScore=7&maxScore=9.5&minVotes=20&rating=12&keywords=818,10,818&withoutKeywords=5,3&studio=3' +
        '&service=8&sort=title.asc',
      SETTINGS,
    );
    expect(rest).toEqual({
      with_genres: '12',
      with_original_language: 'ko',
      'primary_release_date.gte': '1990-01-01',
      'primary_release_date.lte': '1999-12-31',
      'with_runtime.gte': '60',
      'with_runtime.lte': '120',
      'vote_average.gte': '7',
      'vote_average.lte': '9.5',
      'vote_count.gte': '20',
      certification: '12',
      certification_country: 'DE',
      with_keywords: '10,818',
      without_keywords: '3|5',
      with_companies: '3',
      with_watch_providers: '8',
      watch_region: 'GB',
      sort_by: 'title.asc',
    });
    expect(body).toMatchObject({ totalTitles: 41, titles: [{ tmdbId: 603 }] });
  });

  it('has names of its own for series, and their status', async () => {
    const { rest } = await asked('type=series&from=2020-01-01&status=canceled&network=49&sort=title.desc');
    expect(rest).toEqual({
      'first_air_date.gte': '2020-01-01',
      'first_air_date.lte': '2100-01-01',
      with_networks: '49',
      with_status: '4',
      sort_by: 'name.desc',
    });
    // Returning is number 0.
    expect((await asked('type=series&status=returning')).rest).toMatchObject({ with_status: '0' });
  });

  it('without any, asks for the most popular titles in the languages of the settings', async () => {
    expect((await asked('type=movie', SETTINGS)).rest).toEqual({
      with_original_language: 'da|en',
      sort_by: 'popularity.desc',
    });
  });

  it.each([
    // Not what is announced for years from now.
    ['sort=date.desc', { 'primary_release_date.gte': '1870-01-01', 'primary_release_date.lte': '2026-12-29', sort_by: 'primary_release_date.desc' }],
    ['sort=date.desc&from=2027-01-01', { 'primary_release_date.gte': '2027-01-01', 'primary_release_date.lte': '2100-01-01', sort_by: 'primary_release_date.desc' }],
    ['sort=date.desc&to=2028-01-01', { 'primary_release_date.gte': '1870-01-01', 'primary_release_date.lte': '2028-01-01', sort_by: 'primary_release_date.desc' }],
    ['sort=date.asc', { 'primary_release_date.gte': '1870-01-01', 'primary_release_date.lte': '2100-01-01', sort_by: 'primary_release_date.asc' }],
    // One vote is no score.
    ['sort=score.desc', { 'vote_count.gte': '100', sort_by: 'vote_average.desc' }],
    ['minScore=8', { 'vote_average.gte': '8', 'vote_count.gte': '100', sort_by: 'popularity.desc' }],
    ['minScore=8&minVotes=0', { 'vote_average.gte': '8', 'vote_count.gte': '0', sort_by: 'popularity.desc' }],
    // TMDB has 0 for an unknown length.
    ['maxRuntime=60', { 'with_runtime.gte': '1', 'with_runtime.lte': '60', sort_by: 'popularity.desc' }],
  ])('for %s asks for %j', async (query, expected) => {
    expect((await asked(`type=movie&${query}`)).rest).toEqual(expected);
  });

  it('refuses an age rating that the region does not have', async () => {
    const { get, requests } = await start({ 'certification/movie/list': RATINGS, 'discover/movie': pageWith() }, SETTINGS);
    expect(await get('/browse?type=movie&rating=PG')).toEqual({ status: 400, body: { error: 'invalid_query' } });
    expect(requests.map(({ pathname }) => pathname)).toEqual(['/3/certification/movie/list']);
  });

  it('lists the services and age ratings of the regions, in order', async () => {
    const provider = (provider_id: number, provider_name: string, GB?: number) => ({
      provider_id, provider_name, display_priority: 5, display_priorities: GB === undefined ? {} : { GB, US: 1 },
    });
    const { get, requests } = await start(
      {
        'watch/providers/tv': { results: [provider(1, 'Late', 9), provider(2, 'Unplaced'), provider(8, 'Netflix', 0), { provider_id: 'x' }] },
        'certification/movie/list': RATINGS,
      },
      SETTINGS,
    );
    expect((await get('/services?type=series')).body).toEqual({
      region: 'GB',
      services: [{ id: 8, name: 'Netflix' }, { id: 2, name: 'Unplaced' }, { id: 1, name: 'Late' }],
    });
    expect(requests[0]!.searchParams.get('watch_region')).toBe('GB');
    expect((await get('/ratings')).body).toEqual({ region: 'DE', ratings: ['12'] });
  });

  it('has the mildest rating first, and none for a region without a list', async () => {
    const { get } = await start({ 'certification/movie/list': RATINGS });
    expect((await get('/ratings')).body).toMatchObject({ ratings: ['PG', 'R'] });
    const other = await start({ 'certification/movie/list': RATINGS }, {
      settings: async () => ({ ...DEFAULT_DISCOVER_SETTINGS, releaseRegion: 'FJ' }),
    });
    expect((await other.get('/ratings')).body).toEqual({ region: 'FJ', ratings: [] });
  });

  it('finds keywords and studios by name, and names an id', async () => {
    const { get, requests } = await start({
      'search/keyword': pageWith({ id: 10051, name: 'heist' }, { id: 'x' }),
      'search/company': pageWith({ id: 3, name: 'Pixar', logo_path: null }),
      'network/49': { id: 49, name: 'HBO', headquarters: 'New York' },
    });
    expect((await get('/keywords?q=heist')).body).toEqual({ items: [{ id: 10051, name: 'heist' }] });
    expect(requests[0]!.searchParams.get('query')).toBe('heist');
    expect((await get('/studios?q=pixar')).body).toEqual({ items: [{ id: 3, name: 'Pixar' }] });
    expect((await get('/networks/49')).body).toEqual({ id: 49, name: 'HBO' });
    expect(await get('/keywords/1')).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it('names the studios, networks and keywords of a title', async () => {
    const { get, requests } = await start({
      'movie/603': { ...MOVIE, production_companies: [{ id: 79, name: 'Village Roadshow' }], keywords: { keywords: [{ id: 1, name: 'dystopia' }] } },
      'tv/1396': { ...SERIES, networks: [{ id: 174, name: 'AMC' }], keywords: { results: [{ id: 2, name: 'chemistry' }] } },
    });
    expect((await get('/titles/movie/603')).body).toMatchObject({
      studios: [{ id: 79, name: 'Village Roadshow' }], networks: [], keywords: [{ id: 1, name: 'dystopia' }],
    });
    expect((await get('/titles/series/1396')).body).toMatchObject({
      studios: [], networks: [{ id: 174, name: 'AMC' }], keywords: [{ id: 2, name: 'chemistry' }],
    });
    expect(requests[0]!.searchParams.get('append_to_response')).toContain('keywords');
  });
});

describe('settings (#522)', () => {
  const set = (settings: Partial<DiscoverSettings>) => ({
    settings: async () => ({ ...DEFAULT_DISCOVER_SETTINGS, ...settings }),
  });
  const ids = (body: DiscoverPageDto) => body.titles.map(({ tmdbId }) => tmdbId);

  it('leaves out a movie that ran in the region before, and now comes out digitally', async () => {
    const { get } = await start({
      'discover/movie': pageWith(
        { ...MOVIE, id: 1, release_date: '2026-10-02' },
        { ...MOVIE, id: 2, release_date: '2027-01-15' },
        { ...MOVIE, id: 3, release_date: '' },
      ),
    });
    const { body } = await get('/upcoming?type=movie');
    expect(ids(body)).toEqual([2, 3]);
    expect(body.totalPages).toBe(500);
  });

  describe('the date of a movie in the pop-up', () => {
    const released = (iso_3166_1: string, ...dates: [type: number, date: string][]) => ({
      iso_3166_1,
      release_dates: dates.map(([type, date]) => ({ type, release_date: `${date}T00:00:00.000Z` })),
    });
    // Out in France already; "today" is 2026-12-29.
    const FRENCH = { ...MOVIE, release_date: '2026-10-07' };
    const FRANCE = released('FR', [3, '2026-10-07']);

    it.each([
      ['is that of the region while it is to come there', FRENCH, [FRANCE, released('US', [3, '2027-01-15'])], '2027-01-15'],
      ['goes by the types in the order of the list', FRENCH, [released('US', [1, '2027-01-02'], [4, '2027-01-05'], [2, '2027-01-08'], [3, '2027-02-01'], [3, '2027-01-15'])], '2027-01-15'],
      ['is the digital one without a release in cinemas', FRENCH, [released('US', [5, '2027-01-02'], [4, '2027-01-05'])], '2027-01-05'],
      ['is the first one anywhere without one in the region', FRENCH, [FRANCE], '2026-10-07'],
      ['is that of the region when it is out there, and not yet elsewhere', { ...MOVIE, release_date: '2027-03-01' }, [released('US', [3, '2026-12-11'])], '2026-12-11'],
      ['stays the first one for a movie that is out in both', MOVIE, [released('US', [3, '2001-05-04'])], '1999-03-31'],
      ['ignores a broken entry', FRENCH, [null, { iso_3166_1: 'US', release_dates: [{ type: 3, release_date: 'soon' }, { type: 4, release_date: '2027-01-05' }] }], '2027-01-05'],
    ])('%s', async (_name, movie, results, date) => {
      const { get } = await start({ 'movie/603': { ...movie, release_dates: { results } } });
      expect((await get('/titles/movie/603')).body).toMatchObject({ releaseDate: date });
    });

    it('goes by the region of each user, with one request to TMDB', async () => {
      const results = [released('DE', [3, '2027-02-04']), released('GB', [3, '2027-01-22'])];
      const { get, requests } = await start(
        { 'movie/603': { ...FRENCH, release_dates: { results } } },
        { settings: async ({ query }) => ({ ...DEFAULT_DISCOVER_SETTINGS, releaseRegion: String(query.region) }) },
      );
      expect((await get('/titles/movie/603?region=DE')).body).toMatchObject({ releaseDate: '2027-02-04' });
      expect((await get('/titles/movie/603?region=GB')).body).toMatchObject({ releaseDate: '2027-01-22' });
      expect(requests).toHaveLength(1);
      expect(requests[0]!.searchParams.get('append_to_response')).toContain('release_dates');
    });
  });

  it('asks TMDB for the chosen languages, and picks them out of the trending titles itself', async () => {
    const { get, requests } = await start(
      {
        'discover/movie': pageWith(),
        'discover/tv': pageWith(),
        'trending/all/week': pageWith(
          { ...MOVIE, id: 1, media_type: 'movie', original_language: 'en' },
          { ...MOVIE, id: 2, media_type: 'movie', original_language: 'ko' },
          { ...SERIES, id: 3, media_type: 'tv', original_language: 'da' },
          { ...SERIES, id: 4, media_type: 'tv' },
        ),
        'search/multi': pageWith({ ...MOVIE, media_type: 'movie', original_language: 'ko' }),
      },
      set({ languages: ['da', 'en'] }),
    );
    expect(ids((await get('/trending')).body)).toEqual([1, 3]);
    expect(ids((await get('/search?q=a')).body)).toEqual([603]);
    requests.length = 0;
    await get('/browse?type=movie');
    await get('/upcoming');
    expect(requests).toHaveLength(3);
    for (const { searchParams } of requests) {
      expect(searchParams.get('with_original_language')).toBe('da|en');
    }
  });

  it('never answers one user with what was cached for another', async () => {
    const REGIONS: Record<string, string> = { anna: 'DE', ben: 'GB' };
    const { get, requests } = await start(
      { 'discover/movie': pageWith() },
      {
        settings: async ({ query }) => ({
          ...DEFAULT_DISCOVER_SETTINGS,
          releaseRegion: REGIONS[String(query.user)]!,
          languages: query.user === 'anna' ? ['de'] : [],
        }),
      },
    );
    for (const user of ['anna', 'ben', 'anna', 'ben']) await get(`/upcoming?type=movie&user=${user}`);
    for (const user of ['anna', 'ben', 'anna', 'ben']) await get(`/browse?type=movie&user=${user}`);
    // One request for each of them; the second time comes from the cache.
    expect(
      requests.map(({ searchParams }) => [
        searchParams.get('region'),
        searchParams.get('with_original_language'),
      ]),
    ).toEqual([['DE', 'de'], ['GB', null], [null, 'de'], [null, null]]);
  });

  describe('hiding', () => {
    const STATUSES = ['available', 'partly_available', 'missing', 'not_released', 'requested'] as const;
    const statusStore: LibraryStatusStore = {
      statuses: async (type) =>
        new Map(
          type === 'series'
            ? []
            : STATUSES.map((status, index) => [
                index + 1,
                status === 'requested' ? { status, libraryId: null } : { status, libraryId: `m${index}` },
              ]),
        ),
    };
    const list = pageWith(
      ...[1, 2, 3, 4, 5, 6].map((id) => ({
        ...MOVIE, id, media_type: 'movie', release_date: '2027-01-15',
      })),
    );
    const ANSWERS = {
      'trending/movie/week': list,
      'discover/movie': list,
      'search/multi': list,
    };
    const LISTS = ['/trending?type=movie', '/upcoming?type=movie', '/browse?type=movie'];

    it.each([
      [{}, [1, 2, 3, 4, 5, 6]],
      [{ hideInLibrary: true }, [5, 6]],
      // An approved request is in the library, without a file.
      [{ hideRequested: true }, [1, 2, 6]],
      [{ hideInLibrary: true, hideRequested: true }, [6]],
    ])('with %j leaves %j in every list, and everything in the search', async (settings, left) => {
      const { get } = await start(ANSWERS, { ...set(settings), statusStore });
      for (const route of LISTS) expect(ids((await get(route)).body)).toEqual(left);
      expect(ids((await get('/search?q=a')).body)).toHaveLength(6);
    });

    it('does what a list asks for instead of the setting', async () => {
      const { get } = await start(ANSWERS, { ...set({ hideInLibrary: true }), statusStore });
      const other = await start(ANSWERS, { statusStore });
      for (const route of LISTS) {
        expect(ids((await get(`${route}&hideInLibrary=false`)).body)).toHaveLength(6);
        expect(ids((await other.get(`${route}&hideInLibrary=true`)).body)).toEqual([5, 6]);
        expect((await get(`${route}&hideInLibrary=1`)).status).toBe(400);
      }
    });

    it('answers a page where everything is hidden with its number, not as the end', async () => {
      const { get } = await start(
        { 'discover/movie': { ...pageWith({ ...MOVIE, id: 1 }), page: 4 } },
        { ...set({ hideInLibrary: true }), statusStore },
      );
      expect((await get('/browse?type=movie&page=4')).body).toEqual({
        page: 4,
        totalPages: 500,
        totalTitles: null,
        titles: [],
      });
    });
  });
});

describe('hidden modules', () => {
  const ANSWERS = {
    'trending/movie/week': pageWith(MOVIE),
    'discover/movie': pageWith({ ...MOVIE, release_date: '2027-01-15' }),
    'search/movie': pageWith(MOVIE),
    'search/person': pageWith({ id: 6384, name: 'Keanu Reeves' }),
    'genre/movie/list': { genres: [{ id: 12, name: 'Adventure' }] },
  };

  it('leaves the titles of a hidden module out, without asking for them', async () => {
    const { get, requests } = await start(ANSWERS, { hiddenModules: async () => ['tv'] });
    for (const route of ['/trending', '/upcoming', '/search?q=a']) {
      expect((await get(route)).body.titles).toMatchObject([{ type: 'movie', tmdbId: 603 }]);
    }
    expect((await get('/genres')).body).toEqual({
      movie: [{ id: 12, name: 'Adventure' }],
      series: [],
    });
    expect(requests.map(({ pathname }) => pathname)).toEqual([
      '/3/trending/movie/week',
      '/3/discover/movie',
      '/3/search/movie',
      '/3/search/person',
      '/3/genre/movie/list',
    ]);
  });

  it.each([500, 429])('still finds titles when the search for people answers %s', async (status) => {
    const { get } = await start(
      { ...ANSWERS, 'search/person': status },
      { hiddenModules: async () => ['tv'] },
    );
    expect(await get('/search?q=a')).toMatchObject({
      status: 200,
      body: { titles: [{ type: 'movie', tmdbId: 603 }], people: [] },
    });
  });

  it('reports a failed search for titles, even when people are found', async () => {
    const { get } = await start(
      { ...ANSWERS, 'search/movie': 500 },
      { hiddenModules: async () => ['tv'] },
    );
    expect((await get('/search?q=a')).status).toBe(502);
  });

  it('answers empty lists, and no title, for a hidden type', async () => {
    const { get, requests } = await start({}, { hiddenModules: async () => ['tv', 'movies'] });
    for (const route of ['/trending', '/upcoming', '/browse?type=movie', '/search?q=a']) {
      expect((await get(route)).body).toMatchObject({ page: 1, totalPages: 0, titles: [] });
    }
    for (const route of [
      '/titles/series/1396',
      '/titles/movie/603/credits',
      '/titles/series/1396/seasons/1',
      '/people/6384',
      '/collections/2344',
    ]) {
      expect((await get(route)).status).toBe(404);
    }
    expect((await get('/search?q=tmdb:603')).body.titles).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

describe('people', () => {
  const CREDITS = {
    cast: [
      { ...MOVIE, media_type: 'movie', character: 'Neo' },
      { ...MOVIE, media_type: 'movie', character: 'Thomas' },
      { ...MOVIE, id: 9, media_type: 'movie', title: 'Someday', release_date: '', character: '' },
      // The same number is another title in the other type.
      { ...SERIES, id: 603, media_type: 'tv', character: 'Himself' },
      { ...MOVIE, id: 2, media_type: 'movie', adult: true },
    ],
    crew: [
      { ...MOVIE, media_type: 'movie', job: 'Director' },
      { ...MOVIE, media_type: 'movie', job: 'Writer' },
      { ...MOVIE, media_type: 'movie', job: 'Writer' },
      { ...MOVIE, id: 3, media_type: 'movie', adult: true, job: 'Producer' },
    ],
  };
  const PERSON = {
    id: 6384,
    name: 'Keanu Reeves',
    biography: 'Born in Beirut.',
    birthday: '1964-09-02',
    deathday: null,
    known_for_department: 'Acting',
    profile_path: '/k.jpg',
    combined_credits: CREDITS,
  };

  it('lists a title once for acting and once for the other work, newest first', async () => {
    const statuses = vi.fn<LibraryStatusStore['statuses']>(async (type) =>
      type === 'movie' ? new Map([[603, { libraryId: 'm1', status: 'available' }]]) : new Map(),
    );
    const { get, requests } = await start({ 'person/6384': PERSON }, { statusStore: { statuses } });
    const { body } = await get('/people/6384');
    expect(body).toMatchObject({
      name: 'Keanu Reeves',
      photoUrl: 'https://image.tmdb.org/t/p/h632/k.jpg',
      biography: 'Born in Beirut.',
      knownFor: 'Acting',
      birthday: '1964-09-02',
      deathday: null,
      acting: [
        { type: 'series', tmdbId: 603, role: 'Himself', status: 'not_in_library' },
        { type: 'movie', tmdbId: 603, role: 'Neo, Thomas', status: 'available', libraryId: 'm1' },
        { type: 'movie', tmdbId: 9, role: null },
      ],
      crew: [{ type: 'movie', tmdbId: 603, role: 'Director, Writer', status: 'available' }],
    });
    // One lookup for each type, for both lists together.
    expect(statuses.mock.calls).toEqual([
      ['movie', [603, 9], NOW],
      ['series', [603], NOW],
    ]);
    expect(requests).toHaveLength(1);
  });

  it('serves someone without a photo, a biography or titles', async () => {
    const { get } = await start({
      'person/7': { id: 7, name: 'Nobody', biography: '', birthday: '1901', profile_path: null },
    });
    expect(await get('/people/7')).toEqual({
      status: 200,
      body: {
        tmdbId: 7, name: 'Nobody', photoUrl: null, knownFor: null, biography: null,
        birthday: null, deathday: null, acting: [], crew: [],
      },
    });
  });

  it('answers 404 for an unknown id', async () => {
    const { get } = await start({});
    expect(await get('/people/8')).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it('leaves out the titles of a hidden module', async () => {
    const { get } = await start({ 'person/6384': PERSON }, { hiddenModules: async () => ['movies'] });
    expect((await get('/people/6384')).body).toMatchObject({
      acting: [{ type: 'series', tmdbId: 603 }],
      crew: [],
    });
  });

  it('are found by a search, without adult ones', async () => {
    const { get } = await start({
      'search/multi': pageWith(
        { id: 6384, name: 'Keanu Reeves', media_type: 'person', known_for_department: 'Acting' },
        { id: 5, name: 'Someone', media_type: 'person', adult: true },
        { ...MOVIE, media_type: 'movie' },
        { ...SERIES, media_type: 'tv' },
      ),
    });
    const { body } = await get('/search?q=a');
    expect(body).toMatchObject({
      titles: [{ tmdbId: 603 }, { tmdbId: 1396 }],
      people: [{ tmdbId: 6384, name: 'Keanu Reeves', photoUrl: null, knownFor: 'Acting' }],
    });
    expect((body as unknown as { people: unknown[] }).people).toHaveLength(1);
  });
});

describe('a search by id', () => {
  it('finds the movie and the series with a TMDB id', async () => {
    const { get } = await start({ 'movie/603': MOVIE, 'tv/603': { ...SERIES, id: 603 } });
    expect((await get('/search?q=TMDB:%20603')).body).toMatchObject({
      totalPages: 1,
      titles: [{ type: 'movie', tmdbId: 603 }, { type: 'series', tmdbId: 603 }],
      people: [],
    });
  });

  it('finds nothing for an id that TMDB does not have, or cannot have', async () => {
    const { get, requests } = await start({});
    expect(await get('/search?q=tmdb:5')).toMatchObject({ status: 200, body: { titles: [] } });
    expect(requests).toHaveLength(2);
    for (const id of ['0', '9999999999']) {
      expect(await get(`/search?q=tmdb:${id}`)).toMatchObject({ status: 200, body: { titles: [] } });
    }
    expect(requests).toHaveLength(2);
  });

  it('reports a failure of TMDB', async () => {
    const { get } = await start({ 'movie/5': 500 });
    expect((await get('/search?q=tmdb:5')).status).toBe(502);
  });

  it.each([
    ['imdb:tt0133093', 'tt0133093', 'imdb_id'],
    ['imdb:133093', 'tt0133093', 'imdb_id'],
    ['tvdb:81189', '81189', 'tvdb_id'],
  ])('looks %s up at TMDB', async (q, id, source) => {
    const { get, requests } = await start({
      [`find/${id}`]: {
        movie_results: [{ ...MOVIE, media_type: 'movie' }, { ...MOVIE, id: 2, adult: true }],
        tv_results: [{ ...SERIES, media_type: 'tv' }],
        person_results: [{ id: 1, name: 'Someone' }],
      },
    });
    expect((await get(`/search?q=${q}`)).body.titles).toMatchObject([
      { type: 'movie', tmdbId: 603 },
      { type: 'series', tmdbId: 1396 },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.searchParams.get('external_source')).toBe(source);
  });

  it('keeps anything else a search by name', async () => {
    const { get, requests } = await start({ 'search/multi': pageWith() });
    await get('/search?q=imdb:../movie/5');
    expect(requests[0]!.pathname).toBe('/3/search/multi');
  });
});

describe('collections', () => {
  it('serves every movie, oldest first, with its status', async () => {
    const { get } = await start(
      {
        'collection/2344': {
          id: 2344,
          name: 'The Matrix Collection',
          overview: '',
          parts: [
            { ...MOVIE, id: 9, title: 'Untitled', release_date: '' },
            { ...MOVIE, id: 604, release_date: '2003-05-15' },
            MOVIE,
            { ...MOVIE, id: 2, adult: true },
          ],
        },
      },
      {
        statusStore: {
          statuses: async (type) =>
            new Map(type === 'movie' ? [[604, { libraryId: 'm2', status: 'missing' }]] : []),
        },
      },
    );
    const { body } = await get('/collections/2344');
    expect(body).toMatchObject({ tmdbId: 2344, name: 'The Matrix Collection', overview: null });
    expect(body.titles.map((t) => [t.tmdbId, t.status])).toEqual([
      [603, 'not_in_library'],
      [604, 'missing'],
      [9, 'not_in_library'],
    ]);
  });

  it('answers 404 for an unknown id, and when movies are hidden', async () => {
    const { get } = await start({});
    expect((await get('/collections/1')).status).toBe(404);
    const hidden = await start({ 'collection/1': { id: 1, name: 'A' } }, { hiddenModules: async () => ['movies'] });
    expect((await hidden.get('/collections/1')).status).toBe(404);
    expect(hidden.requests).toHaveLength(0);
  });
});

describe('the credits of a title', () => {
  it('lists everyone once in the cast and once in each department', async () => {
    const lana = { id: 9340, name: 'Lana Wachowski' };
    const { get, requests } = await start({
      'movie/603': {
        ...MOVIE,
        credits: {
          cast: [
            { ...lana, character: 'Window Cleaner' },
            { id: 1, name: 'Someone', character: 'A' },
            { id: 1, name: 'Someone', character: 'B' },
          ],
          crew: [
            { id: 4, name: 'Bill Pope', department: 'Camera', job: 'Director of Photography' },
            { ...lana, department: 'Writing', job: 'Writer' },
            { ...lana, department: 'Directing', job: 'Director' },
            { ...lana, department: 'Writing', job: 'Characters' },
          ],
        },
      },
    });
    expect((await get('/titles/movie/603/credits')).body).toMatchObject({
      title: { tmdbId: 603, status: 'not_in_library' },
      creators: [],
      cast: [{ tmdbId: 9340, character: 'Window Cleaner' }, { tmdbId: 1, character: 'A, B' }],
      crew: [
        { department: 'Directing', people: [{ tmdbId: 9340, jobs: ['Director'] }] },
        { department: 'Writing', people: [{ tmdbId: 9340, jobs: ['Writer', 'Characters'] }] },
        { department: 'Camera', people: [{ tmdbId: 4 }] },
      ],
    });
    // The pop-up asks for the same, so TMDB is asked once.
    await get('/titles/movie/603');
    expect(requests).toHaveLength(1);
  });

  it('has the creators and the jobs of all seasons of a series', async () => {
    const { get } = await start({
      'tv/1396': {
        ...SERIES,
        created_by: [{ id: 66633, name: 'Vince Gilligan' }],
        aggregate_credits: {
          cast: [],
          crew: [
            { id: 5, name: 'Michelle MacLaren', department: 'Directing', jobs: [{ job: 'Director' }] },
          ],
        },
      },
    });
    expect((await get('/titles/series/1396/credits')).body).toMatchObject({
      creators: [{ name: 'Vince Gilligan' }],
      crew: [{ department: 'Directing', people: [{ name: 'Michelle MacLaren', jobs: ['Director'] }] }],
    });
  });
});

describe('the episodes of a season', () => {
  const EPISODES = {
    episodes: [
      { episode_number: 1, name: 'Pilot', air_date: '2008-01-20' },
      { episode_number: 2, name: '', air_date: null },
      { name: 'Broken' },
    ],
  };

  it('come with their names and air dates', async () => {
    const { get } = await start({ 'tv/1396': SERIES, 'tv/1396/season/0': EPISODES });
    expect((await get('/titles/series/1396/seasons/0')).body).toEqual({
      episodes: [
        { episodeNumber: 1, title: 'Pilot', airDate: '2008-01-20' },
        { episodeNumber: 2, title: null, airDate: null },
      ],
    });
    expect((await get('/titles/series/1396/seasons/7')).status).toBe(404);
  });

  it('stay out for an adult series', async () => {
    const { get } = await start({ 'tv/1': { ...SERIES, adult: true }, 'tv/1/season/1': EPISODES });
    expect((await get('/titles/series/1/seasons/1')).status).toBe(404);
  });
});

describe('title details', () => {
  it('has the collection, the seasons and similar titles that are not recommended already', async () => {
    const { get } = await start(
      {
        'movie/603': {
          ...MOVIE,
          belongs_to_collection: { id: 2344, name: 'The Matrix Collection' },
          recommendations: pageWith({ ...MOVIE, id: 604 }),
          similar: pageWith({ ...MOVIE, id: 604 }, { ...MOVIE, id: 605 }),
        },
        'tv/1396': {
          ...SERIES,
          seasons: [
            { season_number: 0, episode_count: 9 },
            { season_number: 1, episode_count: 7 },
          ],
        },
      },
      {
        statusStore: {
          statuses: async (type) =>
            new Map(type === 'movie' ? [[605, { libraryId: 'm5', status: 'available' }]] : []),
        },
      },
    );
    const movie = (await get('/titles/movie/603')).body as unknown as { similar: unknown[] };
    expect(movie).toMatchObject({
      collection: { tmdbId: 2344, name: 'The Matrix Collection' },
      seasons: [],
      recommendations: [{ tmdbId: 604, status: 'not_in_library' }],
      similar: [{ tmdbId: 605, status: 'available', libraryId: 'm5' }],
    });
    expect(movie.similar).toHaveLength(1);
    expect((await get('/titles/series/1396')).body).toMatchObject({
      collection: null,
      seasons: [
        { seasonNumber: 1, episodeCount: 7 },
        { seasonNumber: 0, episodeCount: 9 },
      ],
      similar: [],
    });
  });

  it('serves a movie with its director, cast, trailer and recommendations', async () => {
    const { get, requests } = await start(
      {
        'movie/603': {
          ...MOVIE,
          runtime: 136,
          genres: [{ id: 28, name: 'Action' }],
          credits: {
            cast: [{ id: 6384, name: 'Keanu Reeves', character: 'Neo', profile_path: '/k.jpg' }],
            crew: [
              { id: 9340, name: 'Lana Wachowski', job: 'Director' },
              { id: 1, name: 'Someone', job: 'Editor' },
            ],
          },
          videos: {
            results: [
              { site: 'Vimeo', type: 'Trailer', key: '1', official: true },
              { site: 'YouTube', type: 'Trailer', key: 'x"onclick', official: true },
              { site: 'YouTube', type: 'Trailer', key: 'fan-made', official: false },
              { site: 'YouTube', type: 'Trailer', key: 'm8e-FF8MsqU', official: true },
            ],
          },
          recommendations: pageWith({ ...MOVIE, id: 604, title: 'The Matrix Reloaded' }),
        },
      },
      {
        statusStore: {
          statuses: async (type) =>
            new Map(type === 'movie' ? [[604, { libraryId: 'm2', status: 'missing' }]] : []),
        },
      },
    );
    const { body } = await get('/titles/movie/603');
    expect(body).toMatchObject({
      type: 'movie',
      title: 'The Matrix',
      status: 'not_in_library',
      runtimeMinutes: 136,
      seasonCount: null,
      genres: [{ id: 28, name: 'Action' }],
      makers: [{ tmdbId: 9340, name: 'Lana Wachowski', photoUrl: null }],
      cast: [
        {
          tmdbId: 6384,
          name: 'Keanu Reeves',
          character: 'Neo',
          photoUrl: 'https://image.tmdb.org/t/p/w185/k.jpg',
        },
      ],
      trailerUrl: 'https://www.youtube.com/watch?v=m8e-FF8MsqU',
      recommendations: [{ tmdbId: 604, status: 'missing', libraryId: 'm2' }],
    });
    expect(requests).toHaveLength(1);
  });

  it('serves a series with its creators and the cast of all seasons', async () => {
    const { get } = await start({
      'tv/1396': {
        ...SERIES,
        number_of_seasons: 5,
        created_by: [{ id: 66633, name: 'Vince Gilligan' }],
        aggregate_credits: {
          cast: [{ id: 17419, name: 'Bryan Cranston', roles: [{ character: 'Walter White' }] }],
        },
      },
    });
    expect((await get('/titles/series/1396')).body).toMatchObject({
      type: 'series',
      runtimeMinutes: null,
      seasonCount: 5,
      makers: [{ name: 'Vince Gilligan' }],
      cast: [{ name: 'Bryan Cranston', character: 'Walter White' }],
      trailerUrl: null,
      recommendations: [],
    });
  });

  it('answers 404 for an unknown title and for an adult one', async () => {
    const { get } = await start({ 'movie/2': { ...MOVIE, id: 2, adult: true } });
    for (const id of [1, 2]) {
      expect(await get(`/titles/movie/${id}`)).toEqual({
        status: 404,
        body: { error: 'not_found' },
      });
    }
  });
});

describe('albums and books (#616)', () => {
  const ALBUM_ID = 'f705d323-0008-45e0-b631-f41f3e7189de';
  const LIGHT: Work = {
    ...{ type: 'album', providerId: ALBUM_ID, title: 'First Light', note: null, kind: 'album' },
    ...{ creators: [{ id: 'nova', name: 'Nova Lane' }], releaseDate: '2019', posterUrl: null },
  };
  function sources(album: Partial<WorkCatalog> = {}, book: Partial<WorkCatalog> = {}) {
    const none = {
      search: vi.fn(async () => ({ works: [], creators: [] })),
      find: vi.fn(async () => null),
      creator: vi.fn(async () => null),
    };
    const works: WorkCatalogs = { album: { ...none, ...album }, book: { ...none, ...book } };
    const workStatusStore: WorkStatusStore = {
      statuses: async () => new Map([[ALBUM_ID, { libraryId: 'a', status: 'missing' }]]),
    };
    return { works, workStatusStore, none };
  }
  const nova = { id: 'nova', name: 'Nova Lane', note: null };

  it('are found without a TMDB key, with what the library has', async () => {
    const { get } = await start(null, sources({
      search: async () => ({ works: [LIGHT, { ...LIGHT, providerId: 'x' }], creators: [nova] }),
      find: async () => LIGHT,
      creator: async () => ({ ...nova, works: [LIGHT], isCut: false }),
    }));
    const inLibrary = { ...LIGHT, status: 'missing', libraryId: 'a' };
    expect((await get('/works/album/search?q=light')).body).toEqual({
      works: [inLibrary, { ...LIGHT, providerId: 'x', status: 'not_in_library', libraryId: null }],
      creators: [nova],
    });
    expect((await get(`/works/album/${ALBUM_ID.toUpperCase()}`)).body).toEqual(inLibrary);
    expect((await get(`/works/album/creators/${ALBUM_ID}`)).body).toMatchObject({
      ...{ name: 'Nova Lane', works: [inLibrary], isCut: false },
    });
  });

  it('answer with a reason code alone when a provider fails', async () => {
    const { get } = await start(null, sources(
      { search: async () => Promise.reject(new MusicMetadataError('rate_limited')) },
      { search: async () => Promise.reject(new BooksMetadataError('unreachable')) },
    ));
    expect(await get('/works/album/search?q=x')).toEqual({ status: 429, body: { error: 'rate_limited' } });
    expect(await get('/works/book/search?q=x')).toEqual({ status: 502, body: { error: 'unreachable' } });
    expect(await get('/works/book/OL1W')).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it('are no longer looked for once the browser gives up', async () => {
    let asked: (signal: AbortSignal | undefined) => void = () => undefined;
    const signal = new Promise<AbortSignal | undefined>((resolve) => (asked = resolve));
    const { get, base, logged } = await start(null, sources({
      search: (_query, gone) => {
        asked(gone);
        return new Promise((_resolve, reject) => {
          gone?.addEventListener('abort', () => reject(gone.reason));
        });
      },
      find: async () => LIGHT,
    }));
    const browser = new AbortController();
    const search = fetch(`${base}/works/album/search?q=x`, { signal: browser.signal });
    const gone = await signal;
    expect(gone?.aborted).toBe(false);
    browser.abort();
    await expect(search).rejects.toThrow();
    await vi.waitFor(() => expect(gone?.aborted).toBe(true));
    expect((await get(`/works/album/${ALBUM_ID}`)).status).toBe(200);
    expect(logged).not.toHaveBeenCalled();
  });

  it('are not looked for in a hidden module', async () => {
    const { none, ...options } = sources();
    const { get } = await start(null, { ...options, hiddenModules: async () => ['music'] });
    expect((await get('/works/album/search?q=x')).body).toEqual({ works: [], creators: [] });
    expect((await get(`/works/album/${ALBUM_ID}`)).status).toBe(404);
    expect((await get(`/works/album/creators/${ALBUM_ID}`)).status).toBe(404);
    expect([none.search, none.find, none.creator].flatMap((asked) => asked.mock.calls)).toEqual([]);
    await get('/works/book/search?q=x');
    expect(none.search).toHaveBeenCalledOnce();
  });

  it.each([
    '/works/movie/search?q=x',
    '/works/album/search',
    '/works/album/OL1W',
    `/works/book/${ALBUM_ID}`,
    '/works/book/OL1A',
    '/works/book/creators/OL1W',
  ])('refuses %s', async (path) => {
    const { get } = await start(null, sources());
    expect(await get(path)).toEqual({ status: 400, body: { error: 'invalid_query' } });
  });
});
