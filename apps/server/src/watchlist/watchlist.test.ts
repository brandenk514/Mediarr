/** The list of #533 is mostly SQL, so this runs over HTTP against Postgres, as in CI. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type MediarrDb } from '@mediarr/db';
import { createLibraryStatusStore } from '@mediarr/module-discover';
import { MovieMetadataError } from '@mediarr/module-movies';
import {
  WATCHLIST_LIMIT,
  type WatchlistDto,
  type WatchlistIdsDto,
  type WatchlistRemoveResponse,
} from '@mediarr/shared';
import { requireAuth } from '../auth/middleware.js';
import type { SessionStore } from '../auth/sessions.js';
import { RedisTimeoutError } from '../lib/redis.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { watchlistRoutes } from './routes.js';
import { createWatchlistService } from './service.js';
import { createWatchlistStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const MISSING_ID = 404;

describe.skipIf(databaseUrl === undefined)('watchlist', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let server: Server;
  let base: string;
  let anna: string;
  let ada: string;
  let hidden: string[];
  /** The TMDB ids that were asked for. */
  let asked: number[];
  let failure: 'timeout' | 'rate_limited' | null;
  let undos: Map<string, string>;
  /** Redis does not answer when something is to change. */
  let isRedisAway: boolean;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    const details = { overview: null, backdropUrl: null, backdropPath: '/wide.jpg' };
    const service = (hasKey: boolean) =>
      createWatchlistService({
        store: createWatchlistStore(db),
        library: createLibraryStatusStore(db),
        undos: {
          get: async (key) => undos.get(key) ?? null,
          set: async (key, value) => {
            if (isRedisAway) throw new RedisTimeoutError();
            undos.set(key, value);
          },
          del: async (key) => {
            if (isRedisAway) throw new RedisTimeoutError();
            undos.delete(key);
          },
        },
        movieMetadataProvider: hasKey
          ? {
              async getMovie(tmdbId) {
                asked.push(tmdbId);
                if (failure !== null) throw new MovieMetadataError(failure);
                if (tmdbId === MISSING_ID) return null;
                return {
                  ...{ ...details, tmdbId, title: `Movie ${tmdbId}`, posterUrl: '/poster.jpg' },
                  ...{ releaseDate: '1927-01-10', runtimeMinutes: null, genres: [], collection: null },
                };
              },
            }
          : null,
        tvMetadataProvider: hasKey
          ? {
              getSeries: async (tmdbId) => ({
                ...{ ...details, tmdbId, title: `Series ${tmdbId}`, posterUrl: null },
                ...{ firstAiredAt: '', status: null, network: null, seasons: [] },
              }),
            }
          : null,
        visibility: { getHidden: async () => hidden },
        mayOpenModule: async () => true,
      });
    const app = express();
    // The API token of a user is their id here.
    app.use(
      requireAuth({ get: async () => null } as unknown as SessionStore, async (userId) => ({
        ...{ userId, username: 'x', role: userId === ada ? 'admin' : 'user' },
        ...{ epoch: '0', createdAt: '' },
      })),
    );
    app.use('/watchlist', watchlistRoutes(service(true)));
    app.use('/without-key', watchlistRoutes(service(false)));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await database?.close();
  });

  beforeEach(async () => {
    hidden = [];
    asked = [];
    failure = null;
    undos = new Map();
    isRedisAway = false;
    await db.delete(schema.users);
    await db.delete(schema.movies);
    await db.delete(schema.tvSeries);
    const users = await db
      .insert(schema.users)
      .values([
        { username: 'anna', passwordHash: 'x' },
        { username: 'ada', passwordHash: 'x', role: 'admin' },
      ])
      .returning();
    [anna, ada] = users.map(({ id }) => id) as [string, string];
  });

  async function call<T>(user: string, method: string, path: string, root = '/watchlist') {
    const res = await fetch(base + root + path, {
      method,
      headers: { authorization: `Bearer ${user}` },
    });
    const text = await res.text();
    return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }
  const add = (user: string, title: string) => call<{ added?: boolean; error?: string }>(user, 'PUT', `/${title}`);
  const remove = async (user: string, title: string) =>
    (await call<WatchlistRemoveResponse>(user, 'DELETE', `/${title}`)).body;
  const list = async (user: string, query = '') =>
    (await call<WatchlistDto>(user, 'GET', query)).body;
  const titles = async (user: string, query = '') =>
    (await list(user, query)).titles.map(({ title }) => title);
  const ids = async (user: string) => (await call<WatchlistIdsDto>(user, 'GET', '/ids')).body.titles;

  it('keeps what TMDB says about a title, the last added first', async () => {
    expect(await add(anna, 'movies/1')).toEqual({ status: 200, body: { added: true } });
    expect(await add(anna, 'tv/1')).toEqual({ status: 200, body: { added: true } });
    expect(await list(anna)).toEqual({
      total: 2,
      titles: [
        {
          ...{ module: 'tv', tmdbId: 1, title: 'Series 1', year: null, releaseDate: null },
          ...{ posterUrl: null, backdropUrl: 'https://image.tmdb.org/t/p/w780/wide.jpg' },
          ...{ libraryStatus: 'not_in_library', libraryId: null },
        },
        {
          ...{ module: 'movies', tmdbId: 1, title: 'Movie 1', year: 1927, releaseDate: '1927-01-10' },
          ...{ posterUrl: '/poster.jpg', backdropUrl: 'https://image.tmdb.org/t/p/w780/wide.jpg' },
          ...{ libraryStatus: 'not_in_library', libraryId: null },
        },
      ],
    });
    expect(await db.select().from(schema.mediaRequests)).toEqual([]);
  });

  it('takes adding twice and removing twice for nothing special', async () => {
    await add(anna, 'movies/1');
    await add(anna, 'movies/2');
    expect(await add(anna, 'movies/1')).toEqual({ status: 200, body: { added: false } });
    // It keeps its place, and TMDB is not asked again.
    expect(await titles(anna)).toEqual(['Movie 2', 'Movie 1']);
    expect(asked).toEqual([1, 2]);
    // Only one of two at the same time is what added it.
    const both = await Promise.all([add(anna, 'movies/3'), add(anna, 'movies/3')]);
    expect(both.map(({ status }) => status)).toEqual([200, 200]);
    expect(both.filter(({ body }) => body.added)).toHaveLength(1);
    expect((await remove(anna, 'movies/3')).undoId).not.toBeNull();
    expect(await remove(anna, 'movies/3')).toEqual({ undoId: null });
    expect(await titles(anna)).toEqual(['Movie 2', 'Movie 1']);
  });

  it('puts a removed title back in its place, for its own user only', async () => {
    for (const title of ['movies/1', 'movies/2', 'movies/3']) await add(anna, title);
    const { undoId } = await remove(anna, 'movies/2');
    failure = 'timeout';
    const undo = (user: string) => call(user, 'POST', `/undo/${undoId}`);
    expect(await undo(ada)).toEqual({ status: 404, body: { error: 'undo_expired' } });
    expect((await undo(anna)).status).toBe(204);
    expect(await titles(anna)).toEqual(['Movie 3', 'Movie 2', 'Movie 1']);
    expect(await titles(ada)).toEqual([]);
    expect((await undo(anna)).status).toBe(404);
  });

  it('removes a title without Redis, but then offers no Undo', async () => {
    await add(anna, 'movies/1');
    isRedisAway = true;
    const res = await call<WatchlistRemoveResponse>(anna, 'DELETE', '/movies/1');
    expect(res).toEqual({ status: 200, body: { undoId: null } });
    expect(await titles(anna)).toEqual([]);
  });

  it('says that a title is back when only the rest could not be cleared', async () => {
    await add(anna, 'movies/1');
    const { undoId } = await remove(anna, 'movies/1');
    isRedisAway = true;
    expect((await call(anna, 'POST', `/undo/${undoId}`)).status).toBe(204);
    expect(await titles(anna)).toEqual(['Movie 1']);
  });

  it('is nobody else’s to read or change, not even an admin’s', async () => {
    await add(anna, 'movies/1');
    expect(await list(ada)).toEqual({ titles: [], total: 0 });
    expect(await ids(ada)).toEqual([]);
    expect(await remove(ada, 'movies/1')).toEqual({ undoId: null });
    await add(ada, 'movies/2');
    expect(await ids(anna)).toEqual([{ module: 'movies', tmdbId: 1 }]);
    // Naming someone else changes nothing.
    expect(await titles(ada, `?userId=${anna}`)).toEqual(['Movie 2']);
  });

  it('goes away with its user', async () => {
    await add(anna, 'movies/1');
    await add(ada, 'movies/1');
    await db.delete(schema.users).where(eq(schema.users.id, anna));
    expect(await db.select().from(schema.watchlistTitles)).toMatchObject([{ userId: ada }]);
    expect(await add(anna, 'movies/2')).toEqual({ status: 401, body: { error: 'unauthenticated' } });
  });

  it('says what the library has, whose titles need no TMDB', async () => {
    const [movie] = await db
      .insert(schema.movies)
      .values({ tmdbId: 5, title: 'Nosferatu', year: 1922, filePath: '/movies/n.mkv' })
      .returning();
    await db.insert(schema.tvSeries).values({
      ...{ tmdbId: 6, title: 'Decoy', firstAiredAt: new Date('1957-10-14T00:00:00Z') },
    });
    for (const title of ['movies/5', 'tv/6']) {
      expect((await call(anna, 'PUT', `/${title}`, '/without-key')).status).toBe(200);
    }
    expect((await list(anna)).titles).toMatchObject([
      { title: 'Decoy', year: 1957, releaseDate: '1957-10-14', libraryStatus: 'missing' },
      { title: 'Nosferatu', year: 1922, libraryStatus: 'available', libraryId: movie!.id },
    ]);
    expect(await call(anna, 'PUT', '/movies/7', '/without-key')).toEqual({
      ...{ status: 503, body: { error: 'provider_not_configured' } },
    });
  });

  it('can be searched, a page at a time', async () => {
    for (const id of [1, 2, 11]) await add(anna, `movies/${id}`);
    await add(anna, 'tv/1');
    expect(await list(anna, '?q=MOVIE%201')).toMatchObject({
      ...{ total: 2, titles: [{ tmdbId: 11 }, { tmdbId: 1 }] },
    });
    expect(await list(anna, '?limit=1&offset=1')).toMatchObject({
      ...{ total: 4, titles: [{ tmdbId: 11 }] },
    });
    expect(await titles(anna, '?q=%25')).toEqual([]);
  });

  it('leaves out hidden modules, and shows them again later', async () => {
    await add(anna, 'movies/1');
    await add(anna, 'tv/1');
    hidden = ['tv'];
    expect(await list(anna)).toMatchObject({ total: 1, titles: [{ module: 'movies' }] });
    expect(await add(anna, 'tv/2')).toEqual({ status: 404, body: { error: 'title_not_found' } });
    hidden = [];
    expect(await titles(anna)).toEqual(['Series 1', 'Movie 1']);
  });

  it('refuses what it cannot add', async () => {
    expect(await add(anna, `movies/${MISSING_ID}`)).toEqual({
      ...{ status: 404, body: { error: 'title_not_found' } },
    });
    failure = 'rate_limited';
    expect(await add(anna, 'movies/1')).toEqual({ status: 429, body: { error: 'rate_limited' } });
    for (const title of ['movies/0', 'movies/x', 'movies/-1', 'movies/2147483648', 'music/1']) {
      expect((await add(anna, title)).status).toBe(400);
    }
    expect(await ids(anna)).toEqual([]);
  });

  it('holds a limited number of titles', async () => {
    await db.insert(schema.watchlistTitles).values(
      Array.from({ length: WATCHLIST_LIMIT - 1 }, (_, index) => ({
        ...{ userId: anna, module: 'movies' as const, providerId: String(1000 + index), title: 'M' },
      })),
    );
    const outcomes = await Promise.all([add(anna, 'movies/1'), add(anna, 'movies/2')]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(outcomes.find(({ status }) => status === 409)?.body).toEqual({ error: 'watchlist_full' });
    expect(await ids(anna)).toHaveLength(WATCHLIST_LIMIT);
  });
});
