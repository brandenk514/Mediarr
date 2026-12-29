import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@mediarr/module-api';
import type { DiscoverPageDto } from '@mediarr/shared';
import { createTmdbTransport } from '@mediarr/tmdb';
import type { LibraryStatusStore } from './library-status.js';
import { createDiscoverModule, type DiscoverModuleOptions } from './index.js';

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
  '/titles/movie/603',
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
    '/search',
    '/search?q=%20',
    `/search?q=${'x'.repeat(101)}`,
    '/titles/person/1',
    '/titles/movie/abc',
    '/titles/movie/0',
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
      'primary_release_date.gte': '2026-12-30',
      'primary_release_date.lte': '2027-03-29',
    });
    expect(query('/discover/tv')).toMatchObject({
      'first_air_date.gte': '2026-12-30',
      'first_air_date.lte': '2027-03-29',
    });
  });
});

describe('hidden modules', () => {
  const ANSWERS = {
    'trending/movie/week': pageWith(MOVIE),
    'discover/movie': pageWith(MOVIE),
    'search/movie': pageWith(MOVIE),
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
      '/3/genre/movie/list',
    ]);
  });

  it('answers empty lists, and no title, for a hidden type', async () => {
    const { get, requests } = await start({}, { hiddenModules: async () => ['tv', 'movies'] });
    for (const route of ['/trending', '/upcoming', '/browse?type=movie', '/search?q=a']) {
      expect((await get(route)).body).toEqual({ page: 1, totalPages: 0, titles: [] });
    }
    expect((await get('/titles/series/1396')).status).toBe(404);
    expect(requests).toHaveLength(0);
  });
});

describe('title details', () => {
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
