/** The rules of #343 are half SQL, so this runs over HTTP against Postgres, as in CI. */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  createLibraryStatusStore,
  createWorkCatalogs,
  createWorkStatusStore,
} from '@mediarr/module-discover';
import { MovieMetadataError, type MovieMetadataProvider } from '@mediarr/module-movies';
import { TvMetadataError, type TvMetadataProvider } from '@mediarr/module-tv';
import {
  MEDIA_REQUEST_PENDING_LIMIT,
  type CreateMediaRequestResponse,
  type MediaRequestDto,
  type MediaRequestListDto,
} from '@mediarr/shared';
import { requireAuth } from '../auth/middleware.js';
import type { SessionStore } from '../auth/sessions.js';
import { createKeyedQueue } from '../lib/keyed-queue.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createAddRequest } from '../setup/add-request.js';
import type { AppDeps } from '../setup/context.js';
import { mediaRequestRoutes } from './routes.js';
import { createMediaRequestService } from './service.js';
import { createMediaRequestStore } from './store.js';
import { albumId, artistId, createTestWorks, MERGED_ALBUM_ID } from './test-works.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const MISSING_ID = 404;

type Failure = { error: string };

describe.skipIf(databaseUrl === undefined)('requests', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let server: Server;
  let base: string;
  let anna: string;
  let ben: string;
  let ada: string;
  let axel: string;
  let hidden: string[];
  let closed: string[];
  let areWorksDown: boolean;
  /** What TMDB fails with, if it does. */
  let failure: 'timeout' | 'rate_limited' | null;
  /** What breaks after a series is added, before its episodes are. */
  let seasonFailure: Error | null;
  /** Runs while TMDB is asked for a title. */
  let meanwhile: () => Promise<unknown>;
  /** Runs while MusicBrainz or OpenLibrary is asked for something. */
  let meanwhileAtWorks: () => Promise<unknown>;
  /** The albums that MusicBrainz merged into another one, by the id they had. */
  let merged: Map<string, string>;

  const movieProvider: MovieMetadataProvider = {
    searchMovies: async () => [],
    findByImdbId: async () => null,
    async getMovie(tmdbId) {
      await meanwhile();
      if (failure !== null) throw new MovieMetadataError(failure);
      if (tmdbId === MISSING_ID) return null;
      return {
        tmdbId,
        title: `Movie ${tmdbId}`,
        overview: null,
        posterUrl: `https://image.tmdb.org/${tmdbId}.jpg`,
        backdropUrl: null,
        backdropPath: null,
        releaseDate: '1927-01-10',
        runtimeMinutes: null,
        genres: [],
        collection: null,
      };
    },
  };
  const tvProvider: TvMetadataProvider = {
    searchSeries: async () => [],
    async getSeries(tmdbId) {
      if (failure !== null) throw new TvMetadataError(failure);
      if (tmdbId === MISSING_ID) return null;
      return {
        tmdbId,
        title: `Series ${tmdbId}`,
        overview: null,
        posterUrl: null,
        backdropUrl: null,
        backdropPath: null,
        firstAiredAt: '2001-05-06',
        status: 'Ended',
        network: null,
        seasons: [{ seasonNumber: 1, episodeCount: 1 }],
      };
    },
    async getSeasonEpisodes() {
      if (seasonFailure !== null) throw seasonFailure;
      return [
        {
          ...{ seasonNumber: 1, episodeNumber: 1, title: null, overview: null },
          ...{ airDate: '2001-05-06', stillUrl: null },
        },
      ];
    },
  };

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    const clients = createTestWorks({
      isDown: () => areWorksDown,
      meanwhile: () => meanwhileAtWorks(),
      currentId: (id) => merged.get(id) ?? id,
    });
    const service = (hasKey: boolean) => {
      const metadataProviders = {
        musicMetadataProvider: clients.music,
        booksMetadataProvider: clients.books,
        movieMetadataProvider: hasKey ? movieProvider : null,
        tvMetadataProvider: hasKey ? tvProvider : null,
      };
      const logger = { warn: () => undefined };
      return createMediaRequestService({
        ...metadataProviders,
        store: createMediaRequestStore(db),
        library: createLibraryStatusStore(db),
        works: createWorkCatalogs(clients),
        workLibrary: createWorkStatusStore(db),
        addRequest: createAddRequest({ db, metadataProviders, logger } as unknown as AppDeps),
        visibility: { getHidden: async () => hidden },
        mayOpenModule: async (_session, moduleId) => !closed.includes(moduleId),
        queue: createKeyedQueue(),
      });
    };
    const app = express();
    app.use(express.json());
    // The API token of a user is their id here.
    app.use(
      requireAuth({ get: async () => null } as unknown as SessionStore, async (userId) => ({
        ...{ userId, username: 'x', role: [ada, axel].includes(userId) ? 'admin' : 'user' },
        ...{ epoch: '0', createdAt: '' },
      })),
    );
    app.use('/requests', mediaRequestRoutes(service(true)));
    app.use('/without-key', mediaRequestRoutes(service(false)));
    app.use(((_error, _req, res, _next) => {
      res.status(500).json({ error: 'internal_error' });
    }) as ErrorRequestHandler);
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
    closed = [];
    areWorksDown = false;
    failure = null;
    seasonFailure = null;
    meanwhile = async () => undefined;
    meanwhileAtWorks = async () => undefined;
    merged = new Map();
    await db.delete(schema.users);
    await db.delete(schema.movies);
    await db.delete(schema.tvSeries);
    await db.delete(schema.musicArtists);
    await db.delete(schema.bookAuthors);
    await db.delete(schema.downloadClients);
    const users = await db
      .insert(schema.users)
      .values([
        { username: 'anna', passwordHash: 'x' },
        { username: 'ben', passwordHash: 'x' },
        { username: 'ada', passwordHash: 'x', role: 'admin' },
        { username: 'axel', passwordHash: 'x', role: 'admin' },
      ])
      .returning();
    [anna, ben, ada, axel] = users.map(({ id }) => id) as [string, string, string, string];
  });

  async function call<T>(user: string, method: string, path = '', body?: unknown) {
    const res = await fetch(base + (path.startsWith('/without-key') ? path : `/requests${path}`), {
      method,
      headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }
  /** Such as `[409, 'already_requested']`. */
  async function refusal(answer: Promise<{ status: number; body: unknown }>) {
    const { status, body } = await answer;
    return [status, (body as Failure | null)?.error];
  }

  const ask = (user: string, tmdbId: number, module = 'movies') =>
    call<CreateMediaRequestResponse>(user, 'POST', '', { module, tmdbId });
  async function asked(user: string, tmdbId: number, module = 'movies') {
    const { status, body } = await ask(user, tmdbId, module);
    expect(status).toBe(201);
    return body.request;
  }
  const change = (user: string, { id }: { id: string }, what: 'approve' | 'decline' | 'undo') =>
    call<MediaRequestDto>(user, 'POST', `/${id}/${what}`);
  const list = async (user: string, query = '') =>
    (await call<MediaRequestListDto>(user, 'GET', query)).body;
  const titles = async (user: string, query = '') =>
    (await list(user, query)).requests.map(({ title }) => title);

  const movies = () => db.select().from(schema.movies);
  const removeUser = (id: string) => db.delete(schema.users).where(eq(schema.users.id, id));
  async function grab(
    of: { movieId: string } | { seriesId: string } | { albumId: string } | { bookId: string },
    status: 'sent' | 'failed',
  ) {
    const [client] = await db
      .insert(schema.downloadClients)
      .values({ name: randomUUID(), type: 'qbittorrent', url: 'http://client' })
      .returning();
    await db.insert(schema.downloadGrabs).values({
      // No rule here goes by the module.
      ...{ moduleId: 'movies' as const, ...of, title: 'Release' },
      ...{ downloadUrl: 'magnet:?xt=1', clientId: client!.id, status },
    });
  }

  describe('asking', () => {
    it('keeps what TMDB says about the title', async () => {
      const { status, body } = await ask(anna, 1);
      expect(status).toBe(201);
      expect(body).toEqual({
        approvalError: null,
        request: {
          id: expect.any(String),
          module: 'movies',
          providerId: '1',
          tmdbId: 1,
          title: 'Movie 1',
          creator: null,
          profileName: null,
          year: 1927,
          posterUrl: 'https://image.tmdb.org/1.jpg',
          status: 'pending',
          requestedBy: { id: anna, username: 'anna' },
          requestedAt: expect.any(String),
          decidedBy: null,
          decidedAt: null,
          libraryStatus: 'requested',
          libraryId: null,
        },
      });
      expect(await asked(anna, 1, 'tv')).toMatchObject({ title: 'Series 1', year: 2001 });
      expect(await movies()).toEqual([]);
    });

    it('takes a title once, from whoever asks first', async () => {
      await asked(anna, 1);
      for (const user of [anna, ben, ada]) {
        expect(await refusal(ask(user, 1))).toEqual([409, 'already_requested']);
      }
      const both = await Promise.all([ask(anna, 2), ask(ben, 2)]);
      expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    });

    it('refuses what is in the library, with a file or without', async () => {
      await db.insert(schema.movies).values([
        { tmdbId: 1, title: 'With a file', filePath: '/m/a.mkv' },
        { tmdbId: 2, title: 'Without' },
      ]);
      await db.insert(schema.tvSeries).values({ tmdbId: 3, title: 'Series' });
      expect(await refusal(ask(anna, 1))).toEqual([409, 'already_in_library']);
      expect(await refusal(ask(ada, 2))).toEqual([409, 'already_in_library']);
      expect(await refusal(ask(anna, 3, 'tv'))).toEqual([409, 'already_in_library']);
      // TMDB numbers movies and series separately.
      await asked(anna, 3);
    });

    it('says why there is no such title', async () => {
      expect(await refusal(ask(anna, MISSING_ID))).toEqual([404, 'title_not_found']);
      failure = 'timeout';
      expect(await refusal(ask(anna, 1))).toEqual([502, 'timeout']);
      failure = 'rate_limited';
      expect(await refusal(ask(anna, 1, 'tv'))).toEqual([429, 'rate_limited']);
      const body = { module: 'movies', tmdbId: 1 };
      expect(await refusal(call(anna, 'POST', '/without-key', body))).toEqual([
        503,
        'provider_not_configured',
      ]);
      expect((await list(anna)).total).toBe(0);
    });

    it('checks the input', async () => {
      for (const body of [
        {},
        { module: 'music', tmdbId: 1 },
        { module: 'movies', tmdbId: 0 },
        { module: 'movies', tmdbId: 2 ** 31 },
        { module: 'movies', tmdbId: '1' },
        { module: 'movies', providerId: albumId(1) },
        { module: 'music', providerId: 'OL10W' },
        { module: 'books', providerId: 'OL1A' },
        { module: 'books', providerId: '../OL10W' },
      ]) {
        expect(await refusal(call(anna, 'POST', '', body))).toEqual([400, 'invalid_request']);
      }
      expect(await refusal(call(anna, 'DELETE', '/1'))).toEqual([400, 'invalid_request']);
      expect(await refusal(call(anna, 'GET', '?status=new'))).toEqual([400, 'invalid_request']);
    });

    it('leaves out a module that is hidden or closed to the user', async () => {
      await asked(anna, 1);
      await asked(anna, 1, 'tv');
      hidden = ['movies'];
      expect(await refusal(ask(anna, 2))).toEqual([404, 'title_not_found']);
      expect(await titles(anna)).toEqual(['Series 1']);
      hidden = [];
      closed = ['tv'];
      expect(await refusal(ask(anna, 2, 'tv'))).toEqual([404, 'title_not_found']);
      expect(await titles(anna)).toEqual(['Movie 1']);
      closed = ['tv', 'movies'];
      expect(await list(anna)).toEqual({ requests: [], total: 0 });
    });

    it('caps what one user has waiting, also for requests at the same moment', async () => {
      await db.insert(schema.mediaRequests).values(
        Array.from({ length: MEDIA_REQUEST_PENDING_LIMIT - 1 }, (_, index) => ({
          ...{ module: 'movies' as const, providerId: String(100 + index), title: 'Movie' },
          requestedBy: anna,
        })),
      );
      const answers = await Promise.all([1, 2, 3].map((tmdbId) => ask(anna, tmdbId)));
      expect(answers.map(({ status }) => status).sort()).toEqual([201, 409, 409]);
      expect(await refusal(ask(anna, 4))).toEqual([409, 'request_limit_reached']);
      await asked(ben, 4);
      // What is decided or taken back no longer counts.
      const [first, second] = (await list(anna)).requests;
      await change(ada, first!, 'decline');
      await call(anna, 'DELETE', `/${second!.id}`);
      await asked(anna, 5);
      await asked(anna, 6);
      expect(await refusal(ask(anna, 7))).toEqual([409, 'request_limit_reached']);
    });

    it('does not count what waits in a module that the user cannot see', async () => {
      await db.insert(schema.mediaRequests).values(
        Array.from({ length: MEDIA_REQUEST_PENDING_LIMIT }, (_, index) => ({
          ...{ module: 'tv' as const, providerId: String(100 + index), title: 'Series' },
          requestedBy: anna,
        })),
      );
      expect(await refusal(ask(anna, 1))).toEqual([409, 'request_limit_reached']);
      hidden = ['tv'];
      await asked(anna, 1);
      hidden = [];
      closed = ['tv'];
      await asked(anna, 2);
      closed = [];
      expect(await refusal(ask(anna, 3))).toEqual([409, 'request_limit_reached']);
    });

    it('takes nothing from a user who was deleted', async () => {
      meanwhile = () => removeUser(anna);
      expect(await refusal(ask(anna, 1))).toEqual([401, 'unauthenticated']);
      expect(await db.select().from(schema.mediaRequests)).toEqual([]);
    });
  });

  describe('who sees and does what', () => {
    it('shows users their own requests only, without who decided', async () => {
      const request = await asked(anna, 1);
      await asked(ben, 2);
      await change(ada, request, 'decline');
      expect(await titles(anna)).toEqual(['Movie 1']);
      expect((await list(anna)).requests[0]).toMatchObject({ status: 'declined', decidedBy: null });
      expect(await refusal(call(anna, 'GET', '?scope=all'))).toEqual([403, 'forbidden']);
      expect(await titles(ada)).toEqual([]);
      const all = await list(ada, '?scope=all');
      expect(all).toMatchObject({
        requests: [{ title: 'Movie 2' }, { title: 'Movie 1', decidedBy: { username: 'ada' } }],
        total: 2,
      });
    });

    it('filters by status, and counts all pages', async () => {
      const first = await asked(anna, 1);
      await asked(ben, 2);
      await asked(anna, 3);
      await change(ada, first, 'decline');
      expect(await titles(ada, '?scope=all&status=declined')).toEqual(['Movie 1']);
      const page = await list(ada, '?scope=all&status=pending&limit=1&offset=1');
      expect(page).toMatchObject({ requests: [{ title: 'Movie 2' }], total: 2 });
    });

    it('filters by what the library has of the title', async () => {
      const past = new Date('2001-05-06');
      await db.insert(schema.movies).values([
        { tmdbId: 1, title: 'With a file', filePath: '/m/a.mkv' },
        { tmdbId: 2, title: 'Not out yet', digitalReleaseDate: '2100-01-01' },
        // Its number is that of a series that was asked for.
        { tmdbId: 12, title: 'Another title', filePath: '/m/b.mkv' },
        { tmdbId: null, title: 'Without a match' },
      ]);
      for (const [tmdbId, seasonNumber, filePath] of [
        [11, 1, '/t/a.mkv'],
        [12, 1, null],
        // Only a special, which doesn't count.
        [13, 0, '/t/b.mkv'],
      ] as const) {
        const [series] = await db
          .insert(schema.tvSeries)
          .values({ tmdbId, title: 'Series' })
          .returning();
        const [season] = await db
          .insert(schema.tvSeasons)
          .values({ seriesId: series!.id, seasonNumber })
          .returning();
        await db.insert(schema.tvEpisodes).values([
          { seasonId: season!.id, episodeNumber: '1', airDate: past, filePath },
          { seasonId: season!.id, episodeNumber: '2', airDate: past },
        ]);
      }
      await db.insert(schema.tvSeries).values({ tmdbId: 14, title: 'Without episodes' });
      await db.insert(schema.mediaRequests).values(
        (
          [
            ['movies', 1],
            ['movies', 2],
            // Not in the library any more.
            ['movies', 3],
            ['tv', 11],
            ['tv', 12],
            ['tv', 13],
            ['tv', 14],
          ] as const
        ).map(([module, id], index) => ({
          ...{ module, providerId: String(id), title: `${module} ${id}`, requestedBy: anna },
          ...{ status: 'approved' as const, requestedAt: new Date(2020, 0, 20 - index) },
        })),
      );
      const query = '?status=approved&library=';
      const onTheWay = await list(anna, `${query}on_the_way`);
      expect(onTheWay.requests.map(({ title }) => title)).toEqual([
        'movies 2',
        'tv 12',
        'tv 13',
        'tv 14',
      ]);
      const ready = await list(anna, `${query}ready`);
      expect(ready.requests.map(({ title }) => title)).toEqual(['movies 1', 'tv 11']);
      // Both sides agree with the status that each request comes with.
      const statuses = (of: MediaRequestListDto) => of.requests.map((one) => one.libraryStatus);
      expect(statuses(ready)).toEqual(['available', 'partly_available']);
      expect(statuses(onTheWay)).toEqual(['not_released', 'missing', 'missing', 'missing']);
      expect(await list(anna, `${query}ready&limit=1&offset=1`)).toMatchObject({
        ...{ requests: [{ title: 'tv 11' }], total: 2 },
      });
      expect((await list(ben, `${query}ready`)).total).toBe(0);
      expect(await refusal(call(anna, 'GET', '?library=new'))).toEqual([400, 'invalid_request']);
    });

    it('lets only admins decide', async () => {
      const request = await asked(anna, 1);
      for (const what of ['approve', 'decline', 'undo'] as const) {
        expect(await refusal(change(anna, request, what))).toEqual([403, 'forbidden']);
      }
      expect(await refusal(change(ada, { id: randomUUID() }, 'approve'))).toEqual([
        404,
        'not_found',
      ]);
    });

    it('lets users take back their own request while it is pending', async () => {
      const request = await asked(anna, 1);
      for (const other of [ben, ada]) {
        expect(await refusal(call(other, 'DELETE', `/${request.id}`))).toEqual([404, 'not_found']);
      }
      expect((await call(anna, 'DELETE', `/${request.id}`)).status).toBe(204);
      const again = await asked(ben, 1);
      await change(ada, again, 'decline');
      expect(await refusal(call(ben, 'DELETE', `/${again.id}`))).toEqual([409, 'already_decided']);
    });
  });

  describe('deciding', () => {
    it('adds the title when an admin approves', async () => {
      const { body } = await change(ada, await asked(anna, 1), 'approve');
      const [movie] = await movies();
      expect(movie).toMatchObject({ tmdbId: 1, title: 'Movie 1', monitored: true });
      expect(body).toMatchObject({
        ...{ status: 'approved', decidedBy: { username: 'ada' }, decidedAt: expect.any(String) },
        ...{ libraryStatus: 'missing', libraryId: movie!.id },
      });
      await change(ada, await asked(anna, 1, 'tv'), 'approve');
      expect(await db.select().from(schema.tvEpisodes)).toHaveLength(1);
    });

    it('says when the title is there to watch', async () => {
      await change(ada, await asked(anna, 1), 'approve');
      await db.update(schema.movies).set({ filePath: '/m/a.mkv' });
      expect((await list(anna)).requests[0]).toMatchObject({
        ...{ status: 'approved', libraryStatus: 'available' },
      });
    });

    it('adds nothing when an admin declines, and the title can be requested again', async () => {
      const request = await asked(anna, 1);
      expect((await change(ada, request, 'decline')).body).toMatchObject({
        ...{ status: 'declined', libraryStatus: 'not_in_library' },
      });
      expect(await movies()).toEqual([]);
      await asked(ben, 1);
    });

    it('decides once, however many admins do', async () => {
      const request = await asked(anna, 1);
      const answers = await Promise.all([
        change(ada, request, 'approve'),
        change(axel, request, 'approve'),
        change(axel, request, 'decline'),
      ]);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
      expect(await refusal(change(ada, request, 'decline'))).toEqual([409, 'already_decided']);
      const [row] = (await list(ada, '?scope=all')).requests;
      expect(await movies()).toHaveLength(row!.status === 'approved' ? 1 : 0);
    });

    it("approves an admin's own request at once, without a cap", async () => {
      await db.insert(schema.mediaRequests).values(
        Array.from({ length: MEDIA_REQUEST_PENDING_LIMIT }, (_, index) => ({
          ...{ module: 'movies' as const, providerId: String(100 + index), title: 'Movie' },
          requestedBy: ada,
        })),
      );
      const { status, body } = await ask(ada, 1);
      expect(status).toBe(201);
      expect(body).toMatchObject({
        approvalError: null,
        request: { status: 'approved', requestedBy: { id: ada }, decidedBy: { id: ada } },
      });
      expect(await movies()).toHaveLength(1);
    });

    it('stays pending when the title cannot be added, and says why', async () => {
      const request = await asked(anna, 1);
      failure = 'timeout';
      expect(await refusal(change(ada, request, 'approve'))).toEqual([502, 'timeout']);
      failure = null;
      // Without a year, nobody knows whether this is the same movie.
      const [unmatched] = await db.insert(schema.movies).values({ title: 'Movie 1' }).returning();
      expect(await refusal(change(ada, request, 'approve'))).toEqual([409, 'title_conflict']);
      expect((await list(anna)).requests[0]).toMatchObject({
        ...{ status: 'pending', decidedAt: null, libraryStatus: 'requested' },
      });
      await db.delete(schema.movies).where(eq(schema.movies.id, unmatched!.id));
      expect((await change(ada, request, 'approve')).status).toBe(200);
    });

    it("keeps an admin's own request when adding fails", async () => {
      await db.insert(schema.movies).values({ title: 'Movie 1' });
      const { status, body } = await ask(ada, 1);
      expect(status).toBe(201);
      expect(body).toMatchObject({
        approvalError: 'title_conflict',
        request: { status: 'pending', decidedBy: null },
      });
    });

    it('approves a title that got into the library in the meantime', async () => {
      const request = await asked(anna, 1);
      await db.insert(schema.movies).values({ tmdbId: 1, title: 'Movie 1' });
      expect((await list(anna)).requests[0]).toMatchObject({ libraryStatus: 'missing' });
      expect((await change(ada, request, 'approve')).body.status).toBe('approved');
      expect(await movies()).toHaveLength(1);
      expect(await refusal(change(ada, request, 'undo'))).toEqual([409, 'title_not_added']);
      expect(await movies()).toHaveLength(1);
    });
  });

  describe('undo', () => {
    async function decided(what: 'approve' | 'decline', module = 'movies') {
      const request = await asked(anna, 1, module);
      expect((await change(ada, request, what)).status).toBe(200);
      return request;
    }

    it('makes a declined request pending again', async () => {
      const request = await decided('decline');
      expect((await change(axel, request, 'undo')).body).toMatchObject({
        ...{ status: 'pending', decidedBy: null, decidedAt: null },
      });
      expect(await refusal(change(ada, request, 'undo'))).toEqual([409, 'not_decided']);
    });

    it('takes the title of an approved one out again', async () => {
      const request = await decided('approve');
      expect((await change(ada, request, 'undo')).body).toMatchObject({
        ...{ status: 'pending', libraryStatus: 'requested', libraryId: null },
      });
      expect(await movies()).toEqual([]);
      expect((await change(ada, request, 'approve')).body.status).toBe('approved');
      expect(await movies()).toHaveLength(1);
      const series = await decided('approve', 'tv');
      expect((await change(ada, series, 'undo')).status).toBe(200);
      expect(await db.select().from(schema.tvSeries)).toEqual([]);
    });

    it('works when an admin removed the title already', async () => {
      const request = await decided('approve');
      await db.delete(schema.movies);
      expect((await change(ada, request, 'undo')).body.status).toBe('pending');
    });

    it('keeps a title that something was grabbed for, even without success', async () => {
      const request = await decided('approve');
      await grab({ movieId: (await movies())[0]!.id }, 'failed');
      expect(await refusal(change(ada, request, 'undo'))).toEqual([409, 'already_grabbed']);
      const series = await decided('approve', 'tv');
      const [row] = await db.select().from(schema.tvSeries);
      await grab({ seriesId: row!.id }, 'sent');
      expect(await refusal(change(ada, series, 'undo'))).toEqual([409, 'already_grabbed']);
      expect((await list(anna, '?status=approved')).total).toBe(2);
      expect(await movies()).toHaveLength(1);
    });

    it('keeps a title that has a file or was matched to another one', async () => {
      const request = await decided('approve');
      await db.update(schema.movies).set({ filePath: '/m/a.mkv' });
      expect(await refusal(change(ada, request, 'undo'))).toEqual([409, 'has_file']);
      await db.update(schema.movies).set({ filePath: null, tmdbId: 2 });
      expect(await refusal(change(ada, request, 'undo'))).toEqual([409, 'title_not_added']);
      expect(await movies()).toHaveLength(1);
    });

    it('takes out a title whose approval was cut short after adding it', async () => {
      const request = await asked(anna, 1, 'tv');
      seasonFailure = new Error('connection lost');
      expect((await change(ada, request, 'approve')).status).toBe(500);
      seasonFailure = null;
      expect(await db.select().from(schema.tvSeries)).toHaveLength(1);
      expect((await list(anna)).requests[0]).toMatchObject({ status: 'pending' });
      expect((await change(ada, request, 'approve')).body.status).toBe('approved');
      expect(await db.select().from(schema.tvEpisodes)).toHaveLength(1);
      expect((await change(ada, request, 'undo')).status).toBe(200);
      expect(await db.select().from(schema.tvSeries)).toEqual([]);
    });

    it('approves again when the title of a cut short approval is another one now', async () => {
      const request = await asked(anna, 1, 'tv');
      seasonFailure = new Error('connection lost');
      expect((await change(ada, request, 'approve')).status).toBe(500);
      seasonFailure = null;
      await db.update(schema.tvSeries).set({ tmdbId: 2, title: 'Series 2' });
      expect((await change(ada, request, 'approve')).status).toBe(200);
      expect((await change(ada, request, 'undo')).status).toBe(200);
      expect(await db.select().from(schema.tvSeries)).toMatchObject([{ tmdbId: 2 }]);
    });

    it('keeps a decision about a title that the library got in another way since', async () => {
      const declined = await decided('decline');
      const approved = await asked(ben, 1);
      await change(ada, approved, 'approve');
      expect(await refusal(change(ada, declined, 'undo'))).toEqual([409, 'already_in_library']);
      // The title that the first approval added is gone, and a second one added it again.
      await db.delete(schema.movies);
      await change(ada, await asked(ben, 1), 'approve');
      expect(await refusal(change(ada, approved, 'undo'))).toEqual([409, 'already_in_library']);
      expect((await list(ada, '?scope=all&status=pending')).total).toBe(0);
      expect(await movies()).toHaveLength(1);
    });

    it('leaves a title alone that somebody asked for again', async () => {
      const request = await decided('decline');
      await asked(ben, 1);
      expect(await refusal(change(ada, request, 'undo'))).toEqual([409, 'already_requested']);
    });
  });

  describe('deleting a user', () => {
    it('deletes their requests and keeps what was added', async () => {
      await change(ada, await asked(anna, 1), 'approve');
      await asked(anna, 2);
      await removeUser(anna);
      expect((await list(ada, '?scope=all')).total).toBe(0);
      expect(await movies()).toHaveLength(1);
      await asked(ben, 2);
    });

    it('keeps the requests that they decided', async () => {
      const request = await asked(anna, 1);
      await change(ada, request, 'approve');
      await removeUser(ada);
      expect((await list(axel, '?scope=all')).requests).toMatchObject([
        { status: 'approved', decidedBy: null, decidedAt: expect.any(String) },
      ]);
      expect((await change(axel, request, 'undo')).status).toBe(200);
    });

    it('approves the request when the admin goes while the title is added', async () => {
      const request = await asked(anna, 1);
      meanwhile = () => removeUser(ada);
      expect((await change(ada, request, 'approve')).body).toMatchObject({
        ...{ status: 'approved', decidedBy: null, decidedAt: expect.any(String) },
      });
      meanwhile = async () => undefined;
      expect((await change(axel, request, 'undo')).status).toBe(200);
      expect(await movies()).toEqual([]);
    });

    it('answers "not found" when they go while their request is approved', async () => {
      const request = await asked(anna, 1);
      meanwhile = () => removeUser(anna);
      expect(await refusal(change(ada, request, 'approve'))).toEqual([404, 'not_found']);
    });
  });

  describe('albums and books', () => {
    const WORKS = { music: albumId, books: (number: number) => `OL${9 + number}W` };
    type WorkModule = keyof typeof WORKS;
    const askWork = (user: string, module: WorkModule, number: number) =>
      call<CreateMediaRequestResponse>(user, 'POST', '', {
        ...{ module, providerId: WORKS[module](number) },
      });
    async function askedWork(user: string, module: WorkModule, number: number) {
      const { status, body } = await askWork(user, module, number);
      expect([status, body]).toEqual([201, expect.anything()]);
      return body.request;
    }
    async function approved(module: WorkModule, number: number) {
      const request = await askedWork(anna, module, number);
      const { status, body } = await change(ada, request, 'approve');
      expect([status, body]).toEqual([200, expect.anything()]);
      return body;
    }
    const artists = () => db.select().from(schema.musicArtists);
    const albums = () => db.select().from(schema.musicAlbums);
    const authors = () => db.select().from(schema.bookAuthors);
    const books = () => db.select().from(schema.bookBooks);
    const titlesOf = {
      music: async () => (await albums()).map(({ title }) => title).sort(),
      books: async () => (await books()).map(({ title }) => title).sort(),
    };
    const creatorsOf = {
      music: async () => (await artists()).map(({ name }) => name),
      books: async () => (await authors()).map(({ name }) => name),
    };
    const EACH = [
      ['music', 'First Light', 'Second Sun', 'Nova Lane', 2019],
      ['books', 'The Long Field', 'Short Road', 'Ida Quill', 1950],
    ] as const;

    it.each(EACH)('%s: keeps the title and its maker', async (module, title, _, creator, year) => {
      expect((await askWork(anna, module, 1)).body).toMatchObject({
        approvalError: null,
        request: {
          ...{ module, providerId: WORKS[module](1), tmdbId: null, title, creator, year },
          ...{ status: 'pending', libraryStatus: 'requested' },
        },
      });
      expect(await creatorsOf[module]()).toEqual([]);
      expect(await refusal(askWork(ben, module, 1))).toEqual([409, 'already_requested']);
    });

    it.each(EACH)('%s: adds only the title that was asked for, monitored', async (module, title, second, creator) => {
      expect(await approved(module, 1)).toMatchObject({
        ...{ status: 'approved', libraryStatus: 'missing', libraryId: expect.any(String) },
      });
      expect(await titlesOf[module]()).toEqual([title]);
      expect(await creatorsOf[module]()).toEqual([creator]);
      const rows = [...(await artists()), ...(await albums()), ...(await authors()), ...(await books())];
      expect(rows.map(({ monitored }) => monitored)).toEqual([true, true]);
      await approved(module, 2);
      expect(await titlesOf[module]()).toEqual([title, second].sort());
      expect(await creatorsOf[module]()).toEqual([creator]);
      expect((await list(anna, '?status=approved&library=on_the_way')).total).toBe(2);
    });

    it('shows the profile of the artist, or the default', async () => {
      const [profile] = await db
        .insert(schema.qualityProfiles)
        .values([
          { module: 'music', name: 'Lossless only', qualities: [] },
          { module: 'music', name: 'Any', qualities: [], isDefault: true },
          { module: 'books', name: 'Any book', qualities: [], isDefault: true },
        ])
        .returning();
      await askedWork(anna, 'books', 1);
      await askedWork(anna, 'music', 1);
      const names = async () => (await list(anna)).requests.map((one) => one.profileName);
      expect(await names()).toEqual(['Any', 'Any book']);
      await db.insert(schema.musicArtists).values({
        ...{ artistMbid: artistId(1), name: 'Nova Lane', qualityProfileId: profile!.id },
      });
      expect(await names()).toEqual(['Lossless only', 'Any book']);
      await db.delete(schema.qualityProfiles);
    });

    it('refuses what the library has under the same name, also without an id', async () => {
      const [artist] = await db.insert(schema.musicArtists).values({ name: 'Nova Lane' }).returning();
      await db.insert(schema.musicAlbums).values({ artistId: artist!.id, title: 'first light' });
      const [author] = await db.insert(schema.bookAuthors).values({ name: 'Ida Quill' }).returning();
      await db.insert(schema.bookBooks).values([
        { authorId: author!.id, title: 'The Long Field' },
        // From another year, so it is another book.
        { authorId: author!.id, title: 'Short Road', year: 1999, workKey: 'OL99W' },
      ]);
      expect(await refusal(askWork(anna, 'music', 1))).toEqual([409, 'already_in_library']);
      expect(await refusal(askWork(anna, 'books', 1))).toEqual([409, 'already_in_library']);
      await askedWork(anna, 'books', 2);
    });

    it('refuses what the library has from another year, where that proves nothing', async () => {
      const [artist] = await db
        .insert(schema.musicArtists)
        .values({ artistMbid: artistId(1), name: 'Nova Lane' })
        .returning();
      await db.insert(schema.musicAlbums).values({
        ...{ artistId: artist!.id, title: 'First Light', releaseGroupId: albumId(1), year: 2019 },
      });
      const [author] = await db.insert(schema.bookAuthors).values({ name: 'Ida Quill' }).returning();
      const [book] = await db
        .insert(schema.bookBooks)
        .values({ authorId: author!.id, title: 'Short Road' })
        .returning();
      // An artist has one album of each title, so this one could never be approved.
      expect(await refusal(askWork(anna, 'music', 7))).toEqual([409, 'already_in_library']);
      // The year of an edition, as media servers have it.
      const request = await askedWork(anna, 'books', 1);
      await db.update(schema.bookBooks).set({ year: 2012 });
      expect(await refusal(askWork(anna, 'books', 2))).toEqual([409, 'already_in_library']);
      await db.update(schema.bookBooks).set({ title: 'The Long Field' });
      expect((await change(ada, request, 'approve')).body.libraryId).toBe(book!.id);
      expect(await titlesOf.books()).toEqual(['The Long Field']);
    });

    it('refuses a title that no file could be told to have', async () => {
      expect(await refusal(askWork(anna, 'music', 6))).toEqual([409, 'unusable_title']);
      expect(await refusal(askWork(anna, 'books', 6))).toEqual([409, 'unusable_title']);
      expect((await list(anna)).total).toBe(0);
    });

    it('takes an album that was merged into another one as that one', async () => {
      await askedWork(anna, 'music', 1);
      const merged = { module: 'music', providerId: MERGED_ALBUM_ID.toUpperCase() };
      expect(await refusal(call(ben, 'POST', '', merged))).toEqual([409, 'already_requested']);
    });

    it('says why there is no such title', async () => {
      // Nobody made the fourth, and there is no fifth.
      for (const module of ['music', 'books'] as const) {
        for (const number of [4, 5]) {
          expect(await refusal(askWork(anna, module, number))).toEqual([404, 'title_not_found']);
        }
      }
      areWorksDown = true;
      expect(await refusal(askWork(anna, 'music', 1))).toEqual([429, 'rate_limited']);
      expect(await refusal(askWork(anna, 'books', 1))).toEqual([429, 'rate_limited']);
      hidden = ['books'];
      expect(await refusal(askWork(anna, 'books', 1))).toEqual([404, 'title_not_found']);
      // Movies don't care.
      await asked(anna, 1);
    });

    it('needs no TMDB key', async () => {
      const body = { module: 'music', providerId: albumId(1) };
      expect((await call(anna, 'POST', '/without-key', body)).status).toBe(201);
    });

    it('stays pending when the provider fails, and works afterwards', async () => {
      const request = await askedWork(anna, 'music', 1);
      areWorksDown = true;
      expect(await refusal(change(ada, request, 'approve'))).toEqual([429, 'rate_limited']);
      expect((await list(anna, '?status=pending')).total).toBe(1);
      expect(await artists()).toEqual([]);
      areWorksDown = false;
      expect((await change(ada, request, 'approve')).status).toBe(200);
    });

    it('does not start on an artist or author that nobody monitors', async () => {
      await db.insert(schema.musicArtists).values({
        ...{ artistMbid: artistId(1), name: 'Nova Lane', monitored: false },
      });
      await db.insert(schema.bookAuthors).values({
        ...{ authorKey: 'OL1A', name: 'Ida Quill', monitored: false },
      });
      for (const module of ['music', 'books'] as const) {
        const request = await askedWork(anna, module, 1);
        expect(await refusal(change(ada, request, 'approve'))).toEqual([
          409,
          'creator_not_monitored',
        ]);
        expect(await titlesOf[module]()).toEqual([]);
      }
    });

    it('puts a title of several makers under the one that the library has', async () => {
      await db.insert(schema.musicArtists).values({ artistMbid: artistId(2), name: 'The Tall Ships' });
      await db.insert(schema.bookAuthors).values({ authorKey: 'OL1A', name: 'Ida Quill' });
      const album = await approved('music', 3);
      const book = await approved('books', 3);
      expect(await creatorsOf.music()).toEqual(['The Tall Ships']);
      expect(await creatorsOf.books()).toEqual(['Ida Quill']);
      // Undo leaves the ones that were there.
      expect((await change(ada, album, 'undo')).status).toBe(200);
      expect((await change(ada, book, 'undo')).status).toBe(200);
      expect(await titlesOf.music()).toEqual([]);
      expect(await creatorsOf.music()).toEqual(['The Tall Ships']);
      expect(await creatorsOf.books()).toEqual(['Ida Quill']);
    });

    it('prefers one that is monitored', async () => {
      await db.insert(schema.musicArtists).values([
        { artistMbid: artistId(1), name: 'Nova Lane', monitored: false },
        { artistMbid: artistId(2), name: 'The Tall Ships' },
      ]);
      await db.insert(schema.bookAuthors).values([
        { authorKey: 'OL2A', name: 'Tom Reed', monitored: false },
        { authorKey: 'OL1A', name: 'Ida Quill' },
      ]);
      await approved('music', 3);
      await approved('books', 3);
      const [album] = await albums();
      const [book] = await books();
      expect((await artists()).find(({ id }) => id === album!.artistId)?.name).toBe('The Tall Ships');
      expect((await authors()).find(({ id }) => id === book!.authorId)?.name).toBe('Ida Quill');
    });

    it('undoes an album that was merged into another one while the request waited', async () => {
      const request = await askedWork(anna, 'music', 2);
      merged.set(albumId(2), albumId(8));
      expect((await change(ada, request, 'approve')).body).toMatchObject({
        ...{ status: 'approved', providerId: albumId(8), libraryStatus: 'missing' },
      });
      expect(await albums()).toMatchObject([{ releaseGroupId: albumId(8) }]);
      expect((await change(ada, request, 'undo')).body.status).toBe('pending');
      expect([await albums(), await artists()]).toEqual([[], []]);
    });

    it.each(EACH)('%s: undo waits for an approval of the same maker', async (module, _, second) => {
      const makers = async () => [...(await artists()), ...(await authors())].map(({ id }) => id);
      const first = await approved(module, 1);
      const [maker] = await makers();
      const other = await askedWork(anna, module, 2);
      let undone: ReturnType<typeof change> | undefined;
      meanwhileAtWorks = async () => {
        undone ??= change(ada, first, 'undo');
        // Time enough for it to remove the maker, if nothing stops it.
        await new Promise((resolve) => setTimeout(resolve, 200));
      };
      expect((await change(axel, other, 'approve')).status).toBe(200);
      expect((await undone!).status).toBe(200);
      expect(await makers()).toEqual([maker]);
      expect(await titlesOf[module]()).toEqual([second]);
      // The maker goes with the last title all the same.
      expect((await change(ada, other, 'undo')).status).toBe(200);
      expect(await makers()).toEqual([]);
    });

    it('finds a title that came by name while the request waited', async () => {
      const request = await askedWork(anna, 'music', 1);
      const [artist] = await db.insert(schema.musicArtists).values({ name: 'Nova Lane' }).returning();
      const [album] = await db
        .insert(schema.musicAlbums)
        .values({ artistId: artist!.id, title: 'First Light' })
        .returning();
      await db.insert(schema.musicTracks).values([
        { albumId: album!.id, trackNumber: 1, filePath: '/a/1.flac' },
        { albumId: album!.id, trackNumber: 2 },
      ]);
      expect((await change(ada, request, 'approve')).body).toMatchObject({
        ...{ status: 'approved', libraryStatus: 'partly_available', libraryId: album!.id },
      });
      expect(await titlesOf.music()).toEqual(['First Light']);
      expect((await list(anna, '?library=ready')).total).toBe(1);
      expect((await list(anna, '?library=on_the_way')).total).toBe(0);
      expect(await refusal(change(ada, request, 'undo'))).toEqual([409, 'title_not_added']);
    });

    it.each(EACH)('%s: undo removes the maker with the last title', async (module, title, second, creator) => {
      const first = await approved(module, 1);
      const other = await approved(module, 2);
      expect((await change(ada, first, 'undo')).body).toMatchObject({
        ...{ status: 'pending', libraryStatus: 'requested', libraryId: null },
      });
      expect(await titlesOf[module]()).toEqual([second]);
      expect(await creatorsOf[module]()).toEqual([creator]);
      expect((await change(ada, other, 'undo')).status).toBe(200);
      expect(await titlesOf[module]()).toEqual([]);
      expect(await creatorsOf[module]()).toEqual([]);
      await change(ada, first, 'approve');
      expect(await titlesOf[module]()).toEqual([title]);
    });

    it('keeps a title that was grabbed or has a file', async () => {
      const album = await approved('music', 1);
      const book = await approved('books', 1);
      await db.insert(schema.musicTracks).values({ albumId: album.libraryId!, filePath: '/a.flac' });
      await db.insert(schema.bookEditions).values({ bookId: book.libraryId!, filePath: '/a.epub' });
      expect(await refusal(change(ada, album, 'undo'))).toEqual([409, 'has_file']);
      expect(await refusal(change(ada, book, 'undo'))).toEqual([409, 'has_file']);
      expect((await list(anna, '?library=ready')).requests).toMatchObject([
        { module: 'books', libraryStatus: 'available' },
        { module: 'music', libraryStatus: 'available' },
      ]);
      await grab({ albumId: album.libraryId! }, 'failed');
      await grab({ bookId: book.libraryId! }, 'sent');
      expect(await refusal(change(ada, album, 'undo'))).toEqual([409, 'already_grabbed']);
      expect(await refusal(change(ada, book, 'undo'))).toEqual([409, 'already_grabbed']);
    });

    it('counts toward the same cap', async () => {
      await db.insert(schema.mediaRequests).values(
        Array.from({ length: MEDIA_REQUEST_PENDING_LIMIT }, (_, index) => ({
          ...{ module: 'movies' as const, providerId: String(100 + index), title: 'Movie' },
          requestedBy: anna,
        })),
      );
      expect(await refusal(askWork(anna, 'books', 1))).toEqual([409, 'request_limit_reached']);
    });
  });
});
