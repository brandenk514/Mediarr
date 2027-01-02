/** The rules of #607 are half SQL, so this runs over HTTP against Postgres, as in CI. */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import cookieParser from 'cookie-parser';
import { eq, inArray, sql } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type MediarrDb } from '@mediarr/db';
import { createAudiobooksModule } from '@mediarr/module-audiobooks';
import { replaceSeriesTmdbId } from '@mediarr/module-tv';
import type {
  AudiobookListResponse,
  ListeningBookmarkDto,
  ListeningBookmarksDto,
  ListeningSessionsDto,
  ProgressContinueDto,
  ProgressLookupDto,
  ProgressSeriesDto,
  ProgressTitleDto,
  RootFolderModule,
} from '@mediarr/shared';
import { requireAuth } from '../auth/middleware.js';
import type { SessionStore } from '../auth/sessions.js';
import { RedisTimeoutError } from '../lib/redis.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createAudiobookScanStore } from '../audiobooks-scan/store.js';
import { createTitleStore } from '../titles/store.js';
import { createUserStore } from '../users/store.js';
import { progressRoutes } from './routes.js';
import { createListeningStore } from './listening-store.js';
import { createProgressService } from './service.js';
import { createProgressStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const HOUR = 3_600_000;
const LONG_AGO = new Date('2020-01-01T00:00:00Z');

describe.skipIf(databaseUrl === undefined)('progress', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let server: Server;
  let base: string;
  let anna: string;
  let ben: string;
  let hidden: string[];
  let closed: RootFolderModule[];
  let playedFrom: number | null;
  let undos: Map<string, string>;
  /** Redis does not answer when something is to be deleted. */
  let isRedisAway: boolean;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    const keys: SessionStore = {
      get: async (key) => undos.get(key) ?? null,
      set: async (key, value) => void undos.set(key, value),
      del: async (key) => {
        if (isRedisAway) throw new RedisTimeoutError();
        undos.delete(key);
      },
    };
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    // The API token of a user is their id here; Ben is an admin.
    const auth = requireAuth(keys, async (userId) => ({
      ...{ userId, username: 'x', role: userId === ben ? 'admin' : 'user' },
      ...{ epoch: '0', createdAt: '' },
    }));
    const audiobooks = createAudiobooksModule({
      listener: ({ session }) => ({ userId: session!.userId }),
    });
    const log = () => undefined;
    app.use(
      '/progress/audiobook-list',
      auth,
      audiobooks.createRouter({
        ...{ db, logger: { info: log, warn: log, error: log }, enqueueJob: async () => '' },
      }),
    );
    app.use(
      '/progress',
      auth,
      progressRoutes(
        createProgressService({
          store: createProgressStore(db),
          listening: createListeningStore(db),
          audiobookPlayedFrom: async () => playedFrom,
          titles: createTitleStore(db),
          undos: keys,
          visibility: { getHidden: async () => hidden },
          mayOpenModule: async (_session, moduleId) => !closed.includes(moduleId),
        }),
      ),
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/progress`;
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await database?.close();
  });

  beforeEach(async () => {
    hidden = [];
    closed = [];
    playedFrom = null;
    undos = new Map();
    isRedisAway = false;
    await db.delete(schema.users);
    await db.delete(schema.tvSeries);
    await db.delete(schema.movies);
    await db.delete(schema.musicArtists);
    await db.delete(schema.bookAuthors);
    await db.delete(schema.audiobooks);
    await db.delete(schema.rootFolders);
    const users = await db
      .insert(schema.users)
      .values([
        { username: 'anna', passwordHash: 'x' },
        { username: 'ben', passwordHash: 'x', role: 'admin' },
      ])
      .returning();
    anna = users[0]!.id;
    ben = users[1]!.id;
  });

  async function call<T = unknown>(user: string, method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }

  /** Seconds before now, so that nothing here lies in the future. */
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

  type Video = 'episode' | 'movie';
  const watch = (
    user: string,
    [type, id]: [Video, string],
    part: number,
    recordedAt = ago(0),
    durationMs: number | null = HOUR,
  ) =>
    call<{ applied: boolean; state: ProgressTitleDto }>(user, 'POST', '', {
      ...{ title: { type, id }, positionMs: Math.round(part * HOUR), durationMs, recordedAt },
    });

  async function mark(user: string, title: object, played = true, more: object = {}) {
    const res = await call<{ undoId: string }>(user, 'POST', '/played', { title, played, ...more });
    expect(res.status).toBe(200);
    return res.body.undoId;
  }
  async function notInterested(user: string, type: string, id: string, value = true) {
    const res = await call<{ undoId: string }>(user, 'POST', '/not-interested', {
      ...{ title: { type, id }, notInterested: value },
    });
    expect(res.status).toBe(200);
    return res.body.undoId;
  }
  const undo = async (user: string, id: string) => (await call(user, 'POST', `/undo/${id}`)).status;

  const seriesOf = async (user: string, id: string) =>
    (await call<ProgressSeriesDto>(user, 'GET', `/series/${id}`)).body;
  const titleOf = async (user: string, type: string, id: string) =>
    (await call<ProgressTitleDto>(user, 'GET', `/${type}/${id}`)).body;

  /** Such as `['Film', 'Show 1x02']`. */
  async function toContinue(user: string, query = '') {
    const { body } = await call<ProgressContinueDto>(user, 'GET', `/continue${query}`);
    return body.items.map(({ title, episode }) =>
      episode === null
        ? title.title
        : `${title.title} ${episode.seasonNumber}x${episode.episodeNumber}`,
    );
  }

  async function addMovie(title = 'Film', filePath: string | null = `/m/${title}.mkv`) {
    const libraryFileId = filePath === null ? null : await addLibraryFile();
    const [movie] = await db
      .insert(schema.movies)
      .values({ title, filePath, libraryFileId })
      .returning();
    return movie!.id;
  }

  /** `{ 1: ['1', '2', '!3'] }` is season 1, whose third episode has no file. */
  async function addSeries(title: string, seasons: Record<number, string[]>, tmdbId = 1) {
    const [series] = await db.insert(schema.tvSeries).values({ title, tmdbId }).returning();
    const ids: Record<string, string> = {};
    for (const [seasonNumber, episodes] of Object.entries(seasons)) {
      const [season] = await db
        .insert(schema.tvSeasons)
        .values({ seriesId: series!.id, seasonNumber: Number(seasonNumber) })
        .returning();
      for (const text of episodes) {
        const episodeNumber = text.replace('!', '');
        const hasFile = !text.startsWith('!');
        const [episode] = await db
          .insert(schema.tvEpisodes)
          .values({
            ...{ seasonId: season!.id, episodeNumber, providerCreated: true },
            filePath: hasFile ? `/tv/${title}/${seasonNumber}x${text}.mkv` : null,
            libraryFileId: hasFile ? await addLibraryFile() : null,
          })
          .returning();
        ids[`${seasonNumber}x${episodeNumber}`] = episode!.id;
      }
    }
    return { id: series!.id, episode: (name: string): [Video, string] => ['episode', ids[name]!] };
  }

  const giveFile = ([, id]: [Video, string], addedAt: Date | null = null) =>
    db
      .update(schema.tvEpisodes)
      .set({ filePath: `/tv/${id}.mkv`, addedAt })
      .where(eq(schema.tvEpisodes.id, id));

  async function addLibraryFile(durationMs?: number) {
    const facts = { size: 1, modifiedAt: LONG_AGO, inode: '1', device: '1' };
    const [folder] = await db
      .insert(schema.rootFolders)
      .values({ moduleId: 'tv', path: `/${randomUUID()}` })
      .returning();
    const [file] = await db
      .insert(schema.libraryFiles)
      .values({ rootFolderId: folder!.id, module: 'tv', path: 'a.mkv', ...facts })
      .returning();
    if (durationMs !== undefined) {
      await db
        .insert(schema.libraryFileDetails)
        .values({ fileId: file!.id, ...facts, readAt: LONG_AGO, readerVersion: 1, durationMs });
    }
    return file!.id;
  }

  /** Resolves when a statement of a request waits for a lock of the test's transaction. */
  async function untilOneWaits() {
    for (let i = 0; i < 200; i++) {
      const [row] = await db.execute<{ waiting: boolean }>(
        sql`select exists (select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock') as waiting`,
      );
      if (row?.waiting === true) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('no statement waits for a lock');
  }

  describe('saving a position', () => {
    it('remembers where each user stopped, apart from everyone else', async () => {
      const film = await addMovie();
      expect((await watch(anna, ['movie', film], 0.25)).body).toEqual({
        applied: true,
        state: {
          ...{ positionMs: HOUR / 4, durationMs: HOUR, place: null, progress: 0.25 },
          played: false,
        },
      });
      expect(await titleOf(anna, 'movie', film)).toMatchObject({ positionMs: HOUR / 4 });
      // An admin sees and changes only their own.
      expect(await titleOf(ben, 'movie', film)).toMatchObject({ positionMs: null, played: false });
      await watch(ben, ['movie', film], 0.5);
      await mark(ben, { type: 'movie', id: film });
      await notInterested(ben, 'movie', film);
      expect(await toContinue(anna)).toEqual(['Film']);
      expect(await toContinue(ben)).toEqual([]);
      expect(await titleOf(anna, 'movie', film)).toMatchObject({
        ...{ positionMs: HOUR / 4, played: false, notInterested: false },
      });
    });

    it('ignores an update that arrives late', async () => {
      const film = await addMovie();
      await watch(anna, ['movie', film], 0.5, ago(10));
      const late = await watch(anna, ['movie', film], 0.2, ago(60));
      expect(late.body).toMatchObject({ applied: false, state: { positionMs: HOUR / 2 } });
      expect(await titleOf(anna, 'movie', film)).toMatchObject({ positionMs: HOUR / 2 });
    });

    it('keeps the newest of many updates at once', async () => {
      const film = await addMovie();
      const seconds = [9, 3, 7, 1, 5, 8, 2, 6, 4];
      await Promise.all(seconds.map((s) => watch(anna, ['movie', film], 0.5 - s / 100, ago(s * 10))));
      expect(await titleOf(anna, 'movie', film)).toMatchObject({ positionMs: 0.49 * HOUR });
    });

    it('takes a clock that is ahead as now, so that it does not block other devices', async () => {
      const film = await addMovie();
      await watch(anna, ['movie', film], 0.5, ago(-3600));
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect((await watch(anna, ['movie', film], 0.6)).body.applied).toBe(true);
    });

    it('counts a position beyond the end as the end', async () => {
      const film = await addMovie();
      expect((await watch(anna, ['movie', film], 7)).body.state).toMatchObject({
        ...{ played: true, positionMs: null },
      });
      expect(await toContinue(anna)).toEqual([]);
    });

    it('uses the length of the file when the player does not know it', async () => {
      const show = await addSeries('Show', { 1: ['1'] });
      const [, id] = show.episode('1x1');
      const libraryFileId = await addLibraryFile(HOUR);
      await db.update(schema.tvEpisodes).set({ libraryFileId }).where(eq(schema.tvEpisodes.id, id));
      expect((await watch(anna, ['episode', id], 0.95, ago(0), null)).body.state.played).toBe(true);
    });

    it('follows a book by its place', async () => {
      const [author] = await db.insert(schema.bookAuthors).values({ name: 'A' }).returning();
      const [book] = await db
        .insert(schema.bookBooks)
        .values({ authorId: author!.id, title: 'Dracula' })
        .returning();
      const title = { type: 'book', id: book!.id };
      const read = (fraction: number, recordedAt: string) =>
        call(anna, 'POST', '', { title, place: 'epubcfi(/6/4)', fraction, recordedAt });
      expect((await read(0.5, ago(5))).status).toBe(200);
      expect(await toContinue(anna)).toEqual([]);
      await db.insert(schema.bookEditions).values({ bookId: book!.id, filePath: '/b.epub' });
      expect(await toContinue(anna)).toEqual(['Dracula']);
      expect(await titleOf(anna, 'book', book!.id)).toMatchObject({
        ...{ place: 'epubcfi(/6/4)', progress: 0.5 },
      });
      // Read, but the rest of it is not credits: the place is still there.
      await read(0.9, ago(3));
      expect(await titleOf(anna, 'book', book!.id)).toMatchObject({
        ...{ place: 'epubcfi(/6/4)', progress: null, played: true },
      });
      expect(await toContinue(anna)).toEqual([]);
      await call(anna, 'POST', '/played', { title, played: false, recordedAt: ago(2) });
      expect(await toContinue(anna)).toEqual(['Dracula']);
      await read(1, ago(1));
      expect(await titleOf(anna, 'book', book!.id)).toMatchObject({ place: null, played: true });
      // Closer to 0 than the database can hold: that is the cover.
      expect(await read(1e-50, ago(0))).toMatchObject({
        ...{ status: 200, body: { applied: true, state: { place: null, progress: null } } },
      });
    });

    it('knows a title by its id in capitals too', async () => {
      const film = await addMovie();
      await watch(anna, ['movie', film], 0.5, ago(10));
      const late = await watch(anna, ['movie', film.toUpperCase()], 0.2, ago(60));
      expect(late).toMatchObject({ status: 200, body: { applied: false } });
      expect(await titleOf(anna, 'movie', film.toUpperCase())).toMatchObject({
        positionMs: HOUR / 2,
      });
    });

    it('refuses what makes no sense', async () => {
      const film = await addMovie();
      const good = { title: { type: 'movie', id: film }, positionMs: 1, recordedAt: ago(1) };
      for (const wrong of [
        { positionMs: -1 },
        { positionMs: 2 ** 31 },
        { durationMs: 0 },
        { recordedAt: 'yesterday' },
        { title: { type: 'album', id: film } },
        { title: { type: 'movie', id: '7' } },
        // Postgres does not know this year.
        { recordedAt: '0000-01-01T00:00:00Z' },
        { title: { type: 'book', id: film }, fraction: 0.5, place: 'a\u0000b' },
      ]) {
        const res = await call(anna, 'POST', '', { ...good, ...wrong });
        expect(res, JSON.stringify(wrong)).toEqual({
          ...{ status: 400, body: { error: 'invalid_request' } },
        });
      }
      const unknown = { ...good, title: { type: 'movie', id: randomUUID() } };
      expect((await call(anna, 'POST', '', unknown)).status).toBe(404);
      expect((await call(anna, 'GET', `/movie/${randomUUID()}`)).status).toBe(404);
      expect((await call(anna, 'GET', `/series/${randomUUID()}`)).status).toBe(404);
      expect((await call(anna, 'GET', '/continue?limit=0')).status).toBe(400);
    });
  });

  describe('what to continue', () => {
    it('has the latest first, and only what has a file', async () => {
      const [one, two, gone] = [await addMovie('One'), await addMovie('Two'), await addMovie('Gone')];
      const show = await addSeries('Show', { 1: ['1', '2'] });
      await watch(anna, ['movie', one], 0.5, ago(30));
      await watch(anna, show.episode('1x1'), 1, ago(20));
      await watch(anna, ['movie', two], 0.5, ago(10));
      await watch(anna, ['movie', gone], 0.5, ago(5));
      await db.update(schema.movies).set({ filePath: null }).where(eq(schema.movies.id, gone));
      expect(await toContinue(anna)).toEqual(['Two', 'Show 1x2', 'One']);
      expect(await toContinue(anna, '?limit=2')).toEqual(['Two', 'Show 1x2']);
      // Its progress is kept for when the file is back.
      expect(await titleOf(anna, 'movie', gone)).toMatchObject({ positionMs: HOUR / 2 });
    });

    it('leaves out hidden modules and those the user may not open', async () => {
      const film = await addMovie();
      const show = await addSeries('Show', { 1: ['1'] });
      await watch(anna, ['movie', film], 0.5, ago(2));
      await watch(anna, show.episode('1x1'), 0.5, ago(1));
      hidden = ['tv'];
      expect(await toContinue(anna)).toEqual(['Film']);
      closed = ['movies'];
      expect(await toContinue(anna)).toEqual([]);
      expect((await watch(anna, ['movie', film], 0.6)).status).toBe(404);
      expect((await call(anna, 'GET', `/movie/${film}`)).status).toBe(404);
      const body = { title: { type: 'movie', id: film }, played: true };
      expect((await call(anna, 'POST', '/played', body)).status).toBe(404);
    });

    it('goes on with the unfinished episode, or else the next one, across seasons', async () => {
      const show = await addSeries('Show', { 0: ['1'], 1: ['1', '2', '10'], 2: ['1'] });
      await watch(anna, show.episode('1x1'), 1, ago(50));
      expect(await toContinue(anna)).toEqual(['Show 1x2']);
      await watch(anna, show.episode('1x2'), 0.5, ago(40));
      expect(await toContinue(anna)).toEqual(['Show 1x2']);
      await watch(anna, show.episode('1x2'), 1, ago(30));
      expect(await toContinue(anna)).toEqual(['Show 1x10']);
      await watch(anna, show.episode('1x10'), 1, ago(20));
      expect(await toContinue(anna)).toEqual(['Show 2x1']);
      expect((await seriesOf(anna, show.id)).current).toMatchObject({ seasonNumber: 2 });
      await watch(anna, show.episode('2x1'), 1, ago(10));
      expect(await toContinue(anna)).toEqual([]);
      expect((await seriesOf(anna, show.id)).current).toBeNull();
    });

    it('comes back to a special that was started, but does not go on from one', async () => {
      const show = await addSeries('Show', { 0: ['1', '2'], 1: ['1', '2'] });
      await watch(anna, show.episode('0x1'), 0.5, ago(30));
      expect(await toContinue(anna)).toEqual(['Show 0x1']);
      await watch(anna, show.episode('0x1'), 1, ago(20));
      expect(await toContinue(anna)).toEqual([]);
      await watch(anna, show.episode('1x1'), 1, ago(15));
      await watch(anna, show.episode('0x2'), 1, ago(10));
      expect(await toContinue(anna)).toEqual(['Show 1x2']);
    });

    it('counts a series from what was played last, not from an old unfinished episode', async () => {
      const film = await addMovie();
      const show = await addSeries('Show', { 0: ['1'], 1: ['1', '2'] });
      await watch(anna, show.episode('0x1'), 0.1, ago(90));
      await watch(anna, ['movie', film], 0.5, ago(50));
      expect(await toContinue(anna)).toEqual(['Film', 'Show 0x1']);
      await watch(anna, show.episode('1x1'), 1, ago(10));
      expect(await toContinue(anna)).toEqual(['Show 0x1', 'Film']);
      expect(await toContinue(anna, '?limit=1')).toEqual(['Show 0x1']);
    });

    it('waits for a missing episode in between', async () => {
      const show = await addSeries('Show', { 1: ['1', '!2', '3'] });
      await watch(anna, show.episode('1x1'), 1);
      expect(await toContinue(anna)).toEqual([]);
      await giveFile(show.episode('1x2'));
      expect(await toContinue(anna)).toEqual(['Show 1x2']);
    });

    it('skips what was played already', async () => {
      const show = await addSeries('Show', { 1: ['1', '2', '3', '4'] });
      await watch(anna, show.episode('1x3'), 1, ago(30));
      await watch(anna, show.episode('1x2'), 1, ago(20));
      expect(await toContinue(anna)).toEqual(['Show 1x4']);
    });

    it('takes the episodes of one file as one', async () => {
      const show = await addSeries('Show', { 1: ['1', '2', '3'] });
      const libraryFileId = await addLibraryFile(HOUR);
      for (const name of ['1x1', '1x2']) {
        await db
          .update(schema.tvEpisodes)
          .set({ libraryFileId })
          .where(eq(schema.tvEpisodes.id, show.episode(name)[1]));
      }
      await watch(anna, show.episode('1x1'), 0.5, ago(20));
      expect((await seriesOf(anna, show.id)).episodes).toHaveLength(1);
      await watch(anna, show.episode('1x1'), 1, ago(10));
      expect(await toContinue(anna)).toEqual(['Show 1x3']);
    });

    it('brings a finished series back with a new episode, at the front', async () => {
      const film = await addMovie();
      const show = await addSeries('Show', { 1: ['1', '2'], 2: ['!1'] });
      await mark(anna, { type: 'series', id: show.id }, true, { recordedAt: ago(100) });
      await watch(anna, ['movie', film], 0.5, ago(50));
      expect(await toContinue(anna)).toEqual(['Film']);
      await giveFile(show.episode('2x1'), new Date(ago(10)));
      expect(await toContinue(anna)).toEqual(['Show 2x1', 'Film']);
    });
  });

  describe('played', () => {
    it('is only for what has a file', async () => {
      const film = await addMovie('None', null);
      const show = await addSeries('Show', { 1: ['1', '!2'], 2: ['!1'] });
      const status = async (title: object) =>
        (await call(anna, 'POST', '/played', { title, played: true })).status;
      expect(await status({ type: 'movie', id: film })).toBe(409);
      expect(await status({ type: 'series', id: show.id, seasonNumber: 2 })).toBe(409);
      expect(await status({ type: 'movie', id: randomUUID() })).toBe(404);
      await mark(anna, { type: 'series', id: show.id });
      const { episodes } = await seriesOf(anna, show.id);
      expect(episodes.map((e) => e.episodeId)).toEqual([show.episode('1x1')[1]]);
    });

    it('works for an album and one season', async () => {
      const [artist] = await db.insert(schema.musicArtists).values({ name: 'Band' }).returning();
      const [album] = await db
        .insert(schema.musicAlbums)
        .values({ artistId: artist!.id, title: 'Album' })
        .returning();
      await db.insert(schema.musicTracks).values({ albumId: album!.id, filePath: '/a.flac' });
      await mark(anna, { type: 'album', id: album!.id });
      expect(await titleOf(anna, 'album', album!.id)).toMatchObject({ played: true });
      await mark(anna, { type: 'album', id: album!.id }, false);
      expect(await titleOf(anna, 'album', album!.id)).toMatchObject({ played: false });

      const show = await addSeries('Show', { 1: ['1', '2'], 2: ['1'] });
      await mark(anna, { type: 'series', id: show.id, seasonNumber: 1 });
      expect((await seriesOf(anna, show.id)).episodes).toHaveLength(2);
      expect(await toContinue(anna)).toEqual(['Show 2x1']);
    });

    it('is not undone by an update from before', async () => {
      const film = await addMovie();
      await mark(anna, { type: 'movie', id: film });
      await watch(anna, ['movie', film], 0.5, ago(60));
      expect(await titleOf(anna, 'movie', film)).toMatchObject({ played: true, positionMs: null });
    });

    it('holds against an update from before, also for what was marked like that already', async () => {
      const show = await addSeries('Show', { 1: ['1', '2'] });
      await watch(anna, show.episode('1x1'), 1, ago(60));
      await mark(anna, { type: 'series', id: show.id });
      expect((await watch(anna, show.episode('1x1'), 0.4, ago(30))).body.applied).toBe(false);
      expect(await toContinue(anna)).toEqual([]);

      await db.delete(schema.tvSeries);
      const other = await addSeries('Other', { 1: ['1'] });
      await mark(anna, { type: 'series', id: other.id }, false);
      expect((await watch(anna, other.episode('1x1'), 1, ago(30))).body.applied).toBe(false);
      expect((await seriesOf(anna, other.id)).episodes).toEqual([]);
    });

    it('takes its locks in the order of the metadata refresh', async () => {
      const show = await addSeries('Show', { 1: [] });
      const [season] = await db.select().from(schema.tvSeasons);
      const [low, high] = [`0${randomUUID().slice(1)}`, `f${randomUUID().slice(1)}`];
      // The table has them the other way round.
      for (const [id, episodeNumber] of [[high, '1'], [low, '2']] as const) {
        const filePath = '/tv/both.mkv';
        await db.insert(schema.tvEpisodes).values({ id, seasonId: season!.id, episodeNumber, filePath });
      }
      const lock = (tx: Pick<MediarrDb, 'select'>, id: string) =>
        tx.select().from(schema.tvEpisodes).where(eq(schema.tvEpisodes.id, id)).for('update');
      for (const request of [
        () => call(anna, 'POST', '/played', { title: { type: 'series', id: show.id }, played: false }),
        // It ends both episodes of the file.
        () => watch(anna, ['episode', high], 1),
      ]) {
        const answer = await db.transaction(async (tx) => {
          await lock(tx, low);
          const waiting = request();
          await untilOneWaits();
          await lock(tx, high);
          return { waiting };
        });
        expect((await answer.waiting).status).toBe(200);
      }
    });

    it('from a device that was offline does not beat newer progress', async () => {
      const film = await addMovie();
      await watch(anna, ['movie', film], 0.5, ago(10));
      await mark(anna, { type: 'movie', id: film }, true, { recordedAt: ago(60) });
      expect(await titleOf(anna, 'movie', film)).toMatchObject({ played: false });
    });
  });

  describe('many titles at once (#614)', () => {
    const lookUp = async (user: string, ...titles: string[]) =>
      (await call<ProgressLookupDto>(user, 'GET', `/lookup?titles=${titles.join(',')}`)).body.titles;
    const NEW = { positionMs: null, durationMs: null, place: null, progress: null, played: false };

    it('answers for each user, and says what can play', async () => {
      const film = await addMovie();
      const gone = await addMovie('No file', null);
      await watch(anna, ['movie', film], 0.25);
      const wanted = [`movie:${film}`, `movie:${gone}`];
      const own = { type: 'movie', id: film, canPlay: true, episode: null };
      expect(await lookUp(anna, ...wanted)).toEqual([
        { ...own, ...NEW, positionMs: HOUR / 4, durationMs: HOUR, progress: 0.25 },
        { ...own, ...NEW, id: gone, canPlay: false },
      ]);
      expect((await lookUp(ben, ...wanted))[0]).toEqual({ ...own, ...NEW });
    });

    it('starts a new series with its first episode that has a file', async () => {
      const show = await addSeries('Show', { 0: ['1'], 1: ['!1', '2', '10'] });
      const other = await addSeries('Other', { 1: ['!1'] }, 2);
      const [first, second] = await lookUp(anna, `series:${show.id}`, `series:${other.id}`);
      expect(first).toMatchObject({ ...NEW, canPlay: true, episode: { episodeNumber: '2' } });
      expect(second).toMatchObject({ ...NEW, canPlay: false, episode: null });
      const episode = await lookUp(anna, `episode:${show.episode('1x2')[1]}`);
      expect(episode).toMatchObject([{ canPlay: true, episode: null }]);
    });

    it('offers nothing to play that no scan has found, or whose file is gone', async () => {
      const show = await addSeries('Show', { 1: ['1', '2', '3'] });
      const film = await addMovie();
      const notFound = { filePath: '/there.mkv', libraryFileId: null };
      await db.update(schema.tvEpisodes).set(notFound).where(
        inArray(
          schema.tvEpisodes.id,
          ['1x1', '1x2'].map((name) => show.episode(name)[1]),
        ),
      );
      await watch(anna, ['movie', film], 0.5, ago(20));
      await db.update(schema.libraryFiles).set({ goneAt: new Date() }).where(
        inArray(
          schema.libraryFiles.id,
          db.select({ id: schema.movies.libraryFileId }).from(schema.movies),
        ),
      );
      await mark(anna, { type: 'episode', id: show.episode('1x1')[1] });
      // The second one is next, and has a file, but Play must not skip to the third.
      expect(await seriesOf(anna, show.id)).toMatchObject({
        ...{ hasFile: true, current: { episodeNumber: '2' }, play: null },
      });
      expect(await lookUp(anna, `series:${show.id}`, `movie:${film}`)).toMatchObject([
        { canPlay: false, episode: null },
        { canPlay: false, progress: 0.5 },
      ]);
      const { body } = await call<ProgressContinueDto>(anna, 'GET', '/continue');
      expect(body.items.map(({ title, canPlay }) => [title.title, canPlay])).toEqual([
        ['Show', false],
      ]);
    });

    it('goes on with a series, and offers what is left when the next file is missing', async () => {
      const show = await addSeries('Show', { 1: ['1', '2', '!3', '4'] });
      await watch(anna, show.episode('1x1'), 1, ago(20));
      await watch(anna, show.episode('1x2'), 0.5, ago(10));
      const tile = async () => (await lookUp(anna, `series:${show.id}`))[0];
      expect(await tile()).toMatchObject({ progress: 0.5, episode: { episodeNumber: '2' } });
      await watch(anna, show.episode('1x2'), 1);
      expect(await tile()).toMatchObject({ progress: null, episode: { episodeNumber: '4' } });
      const { current, play } = await seriesOf(anna, show.id);
      expect([current, play?.episodeNumber]).toEqual([null, '4']);
    });

    it('calls a series played without its specials and missing episodes, but not without the rest', async () => {
      const show = await addSeries('Show', { 0: ['1'], 1: ['1', '2', '!3'] });
      const specials = await addSeries('Specials', { 0: ['1'] }, 2);
      await mark(anna, { type: 'series', id: specials.id });
      await mark(anna, { type: 'episode', id: show.episode('1x1')[1] });
      const both = [`series:${show.id}`, `series:${specials.id}`];
      expect((await lookUp(anna, ...both)).map(({ played }) => played)).toEqual([false, true]);
      await mark(anna, { type: 'episode', id: show.episode('1x2')[1] });
      expect((await lookUp(anna, ...both)).map(({ played }) => played)).toEqual([true, true]);
      // Play starts over, not with the special.
      expect(await seriesOf(anna, show.id)).toMatchObject({
        ...{ played: true, hasFile: true, play: { seasonNumber: 1, episodeNumber: '1' } },
      });
      expect((await lookUp(ben, ...both)).map(({ played }) => played)).toEqual([false, false]);
    });

    it('leaves out hidden and closed modules, and refuses nonsense', async () => {
      const film = await addMovie();
      const show = await addSeries('Show', { 1: ['1'] });
      const both = [`movie:${film}`, `series:${show.id}`];
      hidden = ['movies'];
      expect((await lookUp(anna, ...both)).map(({ type }) => type)).toEqual(['series']);
      hidden = [];
      closed = ['tv'];
      expect((await lookUp(anna, ...both)).map(({ type }) => type)).toEqual(['movie']);
      const tooMany = Array.from({ length: 101 }, () => both[0]).join(',');
      for (const titles of ['', 'movie', `track:${film}`, 'movie:1', tooMany]) {
        expect((await call(anna, 'GET', `/lookup?titles=${titles}`)).status).toBe(400);
      }
    });
  });

  describe('undo', () => {
    const rows = () =>
      db
        .select()
        .from(schema.titleProgress)
        .orderBy(schema.titleProgress.episodeId)
        .then((all) => all.map((row) => ({ ...row, id: null })));

    it('gives a half-watched series back exactly as it was', async () => {
      const show = await addSeries('Show', { 1: ['1', '2', '3', '4'], 2: ['1'] });
      await watch(anna, show.episode('1x1'), 1, ago(50));
      await watch(anna, show.episode('1x2'), 1, ago(40));
      await watch(anna, show.episode('1x3'), 0.3, ago(30));
      await watch(anna, show.episode('2x1'), 1, ago(25));
      await watch(anna, show.episode('2x1'), 0.6, ago(20));
      const before = await rows();
      expect(before).toHaveLength(4);
      for (const played of [true, false]) {
        const id = await mark(anna, { type: 'series', id: show.id }, played);
        expect(await rows()).not.toEqual(before);
        expect(await undo(anna, id)).toBe(204);
        expect(await rows()).toEqual(before);
        expect(await undo(anna, id)).toBe(404);
      }
    });

    it('leaves alone what was played since', async () => {
      const show = await addSeries('Show', { 1: ['1', '2'] });
      const id = await mark(anna, { type: 'series', id: show.id });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await watch(anna, show.episode('1x2'), 0.5);
      expect(await undo(anna, id)).toBe(204);
      expect((await seriesOf(anna, show.id)).episodes).toMatchObject([
        { episodeId: show.episode('1x2')[1], positionMs: HOUR / 2 },
      ]);
    });

    it('is done also when Redis could not forget it', async () => {
      const film = await addMovie();
      const id = await mark(anna, { type: 'movie', id: film });
      isRedisAway = true;
      expect(await undo(anna, id)).toBe(204);
      expect(await titleOf(anna, 'movie', film)).toMatchObject({ played: false });
    });

    it('is for the user who did it', async () => {
      const film = await addMovie();
      const id = await mark(anna, { type: 'movie', id: film });
      expect(await undo(ben, id)).toBe(404);
      expect(await titleOf(anna, 'movie', film)).toMatchObject({ played: true });
    });

    it('copes with a title that was removed', async () => {
      const film = await addMovie();
      const marked = await mark(anna, { type: 'movie', id: film });
      const flagged = await notInterested(anna, 'movie', film);
      await db.delete(schema.movies);
      expect([await undo(anna, marked), await undo(anna, flagged)]).toEqual([204, 204]);
    });

    it('copes with a title that is being removed', async () => {
      const film = await addMovie();
      await watch(anna, ['movie', film], 0.5, ago(10));
      const id = await mark(anna, { type: 'movie', id: film });
      const { waiting } = await db.transaction(async (tx) => {
        await tx.delete(schema.movies).where(eq(schema.movies.id, film));
        const answer = undo(anna, id);
        await untilOneWaits();
        return { waiting: answer };
      });
      expect(await waiting).toBe(204);
    });

    it('changes nothing when Undo could not be offered', async () => {
      const film = await addMovie();
      const store = createProgressStore(db);
      const fail = async () => Promise.reject(new Error('no Redis'));
      const target = { type: 'movie', id: film } as const;
      await expect(store.setPlayed(anna, target, true, null, fail)).rejects.toThrow('no Redis');
      expect(await rows()).toEqual([]);
    });
  });

  describe('not interested', () => {
    it('takes a title off the list and keeps its position, until it is played again', async () => {
      const film = await addMovie();
      await watch(anna, ['movie', film], 0.5, ago(30));
      await notInterested(anna, 'movie', film);
      expect(await toContinue(anna)).toEqual([]);
      expect(await titleOf(anna, 'movie', film)).toMatchObject({
        ...{ positionMs: HOUR / 2, notInterested: true },
      });
      // Recorded before the button was pressed: a newer position, but no more than that.
      await watch(anna, ['movie', film], 0.6, ago(10));
      expect(await titleOf(anna, 'movie', film)).toMatchObject({
        ...{ positionMs: 0.6 * HOUR, notInterested: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await watch(anna, ['movie', film], 0.7);
      expect(await toContinue(anna)).toEqual(['Film']);
    });

    it('holds for a series when a new episode arrives, and ends with any episode', async () => {
      const show = await addSeries('Show', { 1: ['1', '!2'] });
      await watch(anna, show.episode('1x1'), 1, ago(30));
      await notInterested(anna, 'series', show.id);
      await giveFile(show.episode('1x2'), new Date());
      expect(await toContinue(anna)).toEqual([]);
      // The page of the series still knows where to go on.
      expect(await seriesOf(anna, show.id)).toMatchObject({
        ...{ notInterested: true, current: { episodeNumber: '2' } },
      });
      expect(await titleOf(anna, ...show.episode('1x1'))).toMatchObject({ notInterested: true });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await watch(anna, show.episode('1x2'), 0.1);
      expect(await toContinue(anna)).toEqual(['Show 1x2']);
    });

    it('can be taken back, by hand and with Undo', async () => {
      const film = await addMovie();
      await watch(anna, ['movie', film], 0.5, ago(30));
      const id = await notInterested(anna, 'movie', film);
      await undo(anna, id);
      expect(await toContinue(anna)).toEqual(['Film']);
      await notInterested(anna, 'movie', film);
      const cleared = await notInterested(anna, 'movie', film, false);
      expect(await toContinue(anna)).toEqual(['Film']);
      await undo(anna, cleared);
      expect(await toContinue(anna)).toEqual([]);
    });

    it('does not come back with Undo after the title was played', async () => {
      const film = await addMovie();
      const show = await addSeries('Show', { 1: ['1'] });
      for (const [type, id, video] of [
        ['movie', film, ['movie', film]],
        ['series', show.id, show.episode('1x1')],
      ] as [string, string, [Video, string]][]) {
        await notInterested(anna, type, id);
        const cleared = await notInterested(anna, type, id, false);
        await new Promise((resolve) => setTimeout(resolve, 5));
        await watch(anna, video, 0.5);
        expect(await undo(anna, cleared)).toBe(204);
        expect(await titleOf(anna, ...video)).toMatchObject({ notInterested: false });
      }
      expect(await toContinue(anna)).toEqual(['Show 1x1', 'Film']);
    });
  });

  describe('audiobooks (#417)', () => {
    const SECOND = 1000;

    async function addAudiobook(title = 'Emma', durationMs: number | null = HOUR) {
      const [book] = await db.insert(schema.audiobooks).values({ title, durationMs }).returning();
      const libraryFileId = await addLibraryFile();
      await db
        .insert(schema.audiobookFiles)
        .values({ bookId: book!.id, libraryFileId, role: 'audio', playOrder: 1 });
      return book!.id;
    }

    const listen = (user: string, id: string, positionMs: number, more: object = {}) =>
      call<{ applied: boolean; state: ProgressTitleDto }>(user, 'POST', '', {
        ...{ title: { type: 'audiobook', id }, positionMs, recordedAt: ago(0), ...more },
      });
    const sessionsOf = async (user: string, query = '') =>
      (await call<ListeningSessionsDto>(user, 'GET', `/sessions${query}`)).body;
    const bookmark = (user: string, id: string, positionMs: number, note?: string | null) =>
      call<ListeningBookmarkDto>(user, 'POST', '/bookmarks', {
        ...{ title: { type: 'audiobook', id }, positionMs, note },
      });
    const bookmarksOf = async (user: string, id: string) =>
      (await call<ListeningBookmarksDto>(user, 'GET', `/audiobook/${id}/bookmarks`)).body.bookmarks;

    it('remembers where each user stopped, and ignores late updates', async () => {
      const book = await addAudiobook();
      await listen(anna, book, HOUR * 0.95, { recordedAt: ago(10) });
      expect(await titleOf(anna, 'audiobook', book)).toEqual({
        ...{ positionMs: HOUR * 0.95, durationMs: HOUR, place: null, progress: 0.95 },
        ...{ played: false, notInterested: false, hasFile: true },
      });
      expect((await listen(anna, book, 5, { recordedAt: ago(20) })).body).toMatchObject({
        ...{ applied: false, state: { positionMs: HOUR * 0.95 } },
      });
      expect(await titleOf(ben, 'audiobook', book)).toMatchObject({ positionMs: null });
      const { body } = await call<ProgressLookupDto>(
        ...([anna, 'GET', `/lookup?titles=audiobook:${book}`] as const),
      );
      expect(body.titles).toMatchObject([{ type: 'audiobook', progress: 0.95, canPlay: false }]);
    });

    it('is played in the last 10 seconds, or from the percentage of the admin', async () => {
      const book = await addAudiobook();
      const at = async (positionMs: number, seconds: number) =>
        (await listen(anna, book, positionMs, { recordedAt: ago(seconds) })).body.state.played;
      expect(await at(HOUR - 11 * SECOND, 9)).toBe(false);
      expect(await at(HOUR - 10 * SECOND, 8)).toBe(true);
      const other = await addAudiobook('Persuasion');
      playedFrom = 80;
      expect((await listen(anna, other, HOUR * 0.79, { recordedAt: ago(5) })).body.state.played).toBe(
        false,
      );
      expect((await listen(anna, other, HOUR * 0.8)).body.state.played).toBe(true);
    });

    it('goes by the length of the whole book, not by what the player says', async () => {
      const book = await addAudiobook();
      const inFile = await listen(anna, book, HOUR / 2, { durationMs: HOUR / 2, recordedAt: ago(5) });
      expect(inFile.body.state).toMatchObject({ played: false, progress: 0.5 });
      expect((await listen(anna, book, HOUR * 5)).body.state).toMatchObject({
        ...{ played: true, positionMs: null },
      });
    });

    it('does not end a book whose length is unknown, whatever the player says', async () => {
      const book = await addAudiobook('Unread', null);
      // Perhaps the length of its first file only.
      const at = async (positionMs: number, seconds: number) =>
        (await listen(anna, book, positionMs, { durationMs: 60_000, recordedAt: ago(seconds) })).body
          .state;
      expect(await at(30_000, 9)).toMatchObject({ played: false, progress: 0.5 });
      expect(await at(59_000, 8)).toMatchObject({ played: false, positionMs: 59_000 });
      expect(await at(HOUR, 7)).toMatchObject({
        ...{ played: false, positionMs: HOUR, durationMs: null, progress: null },
      });
    });

    it('keeps the place in a book that a percentage has ended', async () => {
      const book = await addAudiobook();
      playedFrom = 80;
      await listen(anna, book, HOUR * 0.85, { recordedAt: ago(9) });
      expect(await titleOf(anna, 'audiobook', book)).toMatchObject({
        ...{ played: true, positionMs: HOUR * 0.85, progress: 0.85 },
      });
      await listen(anna, book, HOUR - 5 * SECOND, { recordedAt: ago(5) });
      expect(await titleOf(anna, 'audiobook', book)).toMatchObject({ played: true, positionMs: null });
    });

    it('can be marked, flagged and started over, each with Undo', async () => {
      const book = await addAudiobook();
      const title = { type: 'audiobook', id: book };
      await listen(anna, book, HOUR / 2, { recordedAt: ago(10) });
      const marked = await mark(anna, title);
      expect(await titleOf(anna, 'audiobook', book)).toMatchObject({ played: true, positionMs: null });
      const flagged = await notInterested(anna, 'audiobook', book);
      expect(await titleOf(anna, 'audiobook', book)).toMatchObject({ notInterested: true });
      expect(await undo(anna, flagged)).toBe(204);
      expect(await undo(anna, marked)).toBe(204);
      expect(await titleOf(anna, 'audiobook', book)).toMatchObject({
        ...{ played: false, notInterested: false, positionMs: HOUR / 2 },
      });

      const reset = await call<{ undoId: string }>(anna, 'POST', '/reset', { title });
      expect(reset.status).toBe(200);
      expect(await titleOf(anna, 'audiobook', book)).toMatchObject({ played: false, positionMs: null });
      // From a phone that was offline when it was started over.
      expect((await listen(anna, book, HOUR / 3, { recordedAt: ago(5) })).body.applied).toBe(false);
      expect(await undo(anna, reset.body.undoId)).toBe(204);
      expect(await titleOf(anna, 'audiobook', book)).toMatchObject({ positionMs: HOUR / 2 });
    });

    it('needs an audio file to be marked as played', async () => {
      const book = await addAudiobook();
      await db.update(schema.audiobookFiles).set({ role: 'cover' });
      const played = { title: { type: 'audiobook', id: book }, played: true };
      expect(await call(anna, 'POST', '/played', played)).toMatchObject({
        ...{ status: 409, body: { error: 'no_file' } },
      });
    });

    it('keeps one session while it goes on, also when its updates arrive out of order', async () => {
      const book = await addAudiobook();
      const session = (listenedMs: number) => ({
        session: {
          ...{ id: randomUUID(), startedAt: ago(100) },
          ...{ startPositionMs: 0, listenedMs, deviceName: ' Phone ' },
        },
      });
      const first = session(20 * SECOND);
      const { startedAt, id } = first.session;
      const update = (listenedMs: number) => ({
        session: { ...first.session, listenedMs },
      });
      await listen(anna, book, 40 * SECOND, { ...update(40 * SECOND), recordedAt: ago(60) });
      await listen(anna, book, 20 * SECOND, { ...first, recordedAt: ago(80) });
      await listen(anna, book, 90 * SECOND, { ...update(90 * SECOND), recordedAt: ago(10) });
      const { sessions, total } = await sessionsOf(anna);
      expect(total).toBe(1);
      expect(sessions).toMatchObject([
        {
          ...{ id, startedAt, title: { type: 'audiobook', id: book, name: 'Emma' } },
          ...{ startPositionMs: 0, positionMs: 90 * SECOND, listenedMs: 90 * SECOND },
          deviceName: 'Phone',
        },
      ]);
      // An older one of another device is kept, without moving the position back.
      const offline = { ...session(5 * SECOND), recordedAt: ago(50) };
      expect((await listen(anna, book, 7 * SECOND, offline)).body.applied).toBe(false);
      expect((await sessionsOf(anna)).sessions.map((one) => one.positionMs)).toEqual([
        ...[90 * SECOND, 7 * SECOND],
      ]);
      expect((await sessionsOf(anna, '?limit=1&offset=1')).sessions).toHaveLength(1);
      expect(await sessionsOf(anna, `?type=audiobook&id=${randomUUID()}`)).toEqual({
        ...{ sessions: [], total: 0 },
      });
    });

    it('believes no more listening than time has passed, nor a place outside the book', async () => {
      const book = await addAudiobook();
      const session = { id: randomUUID(), startPositionMs: HOUR * 3, listenedMs: HOUR * 9 };
      await listen(anna, book, HOUR * 4, {
        ...{ session: { ...session, startedAt: ago(70) }, recordedAt: ago(10) },
      });
      const [kept] = (await sessionsOf(anna)).sessions;
      expect(kept).toMatchObject({ startPositionMs: HOUR, positionMs: HOUR });
      expect(Math.abs(kept!.listenedMs - 60 * SECOND)).toBeLessThan(50);
    });

    it('counts the time of a device whose clock is ahead', async () => {
      const book = await addAudiobook();
      const session = { id: randomUUID(), startPositionMs: 0, listenedMs: 30 * SECOND };
      await listen(anna, book, 30 * SECOND, {
        ...{ session: { ...session, startedAt: ago(-3540) }, recordedAt: ago(-3600) },
      });
      const [kept] = (await sessionsOf(anna)).sessions;
      expect(kept!.listenedMs).toBe(30 * SECOND);
      expect(Date.parse(kept!.updatedAt)).toBeLessThanOrEqual(Date.now());
    });

    it('counts all of a session that such a device sends late', async () => {
      const book = await addAudiobook();
      const session = { id: randomUUID(), startPositionMs: 0, startedAt: ago(-1740) };
      // Recorded from 31 minutes to 1 minute ago, by a clock that is an hour ahead.
      for (const listenedMs of [10 * SECOND, 900 * SECOND, 1800 * SECOND]) {
        await listen(anna, book, listenedMs, {
          ...{ session: { ...session, listenedMs }, recordedAt: ago(-1740 - listenedMs / SECOND) },
        });
      }
      const [kept] = (await sessionsOf(anna)).sessions;
      expect(kept).toMatchObject({ positionMs: 1800 * SECOND });
      // The time between two readings of the clock is lost.
      expect(Math.abs(kept!.listenedMs - 1800 * SECOND)).toBeLessThan(SECOND);
    });

    it('has bookmarks, one per place', async () => {
      const book = await addAudiobook();
      const late = (await bookmark(anna, book, 9000, 'Mr Knightley')).body;
      const early = (await bookmark(anna, book, 4000)).body;
      expect(early).toMatchObject({ positionMs: 4000, note: null });
      // Sent twice: the same one, and its note stays.
      expect((await bookmark(anna, book, 9000)).body).toEqual(late);
      expect((await bookmark(anna, book, HOUR * 2, '  ')).body).toMatchObject({
        ...{ positionMs: HOUR, note: null },
      });
      expect((await bookmarksOf(anna, book)).map((one) => one.positionMs)).toEqual([4000, 9000, HOUR]);
      const edited = await call(anna, 'PATCH', `/bookmarks/${early.id}`, { note: 'Box Hill' });
      expect(edited).toMatchObject({ status: 200, body: { id: early.id, note: 'Box Hill' } });
      expect((await call(anna, 'DELETE', `/bookmarks/${late.id}`)).status).toBe(204);
      expect((await call(anna, 'DELETE', `/bookmarks/${late.id}`)).status).toBe(404);
      expect((await bookmarksOf(anna, book)).map((one) => one.note)).toEqual(['Box Hill', null]);
    });

    it('shows nobody the bookmarks and sessions of someone else, admins included', async () => {
      const book = await addAudiobook();
      const { id } = (await bookmark(anna, book, 4000, 'mine')).body;
      const session = { id: randomUUID(), startedAt: ago(60), startPositionMs: 0, listenedMs: 5000 };
      await listen(anna, book, 5000, { session });
      expect(await bookmarksOf(ben, book)).toEqual([]);
      expect(await sessionsOf(ben)).toEqual({ sessions: [], total: 0 });
      expect((await call(ben, 'PATCH', `/bookmarks/${id}`, { note: 'x' })).status).toBe(404);
      expect((await call(ben, 'DELETE', `/bookmarks/${id}`)).status).toBe(404);
      expect((await call(ben, 'DELETE', `/sessions/${session.id}`)).status).toBe(404);
      // The same id, by chance or not, is a session of their own.
      await listen(ben, book, 9000, { session: { ...session, listenedMs: 9000 } });
      expect((await sessionsOf(anna)).sessions).toMatchObject([{ listenedMs: 5000 }]);
      expect((await call(ben, 'DELETE', `/sessions/${session.id}`)).status).toBe(204);
      expect(await bookmarksOf(anna, book)).toMatchObject([{ note: 'mine' }]);
      expect((await sessionsOf(anna)).total).toBe(1);
    });

    it('refuses what makes no sense, and books that are not there or closed', async () => {
      const book = await addAudiobook();
      const session = { id: randomUUID(), startedAt: ago(60), startPositionMs: 0, listenedMs: -1 };
      expect((await listen(anna, book, 1, { session })).status).toBe(400);
      expect((await listen(anna, book, -1)).status).toBe(400);
      expect((await bookmark(anna, book, -1)).status).toBe(400);
      expect((await bookmark(anna, book, 1, 'a\u0000b')).status).toBe(400);
      expect((await bookmark(anna, book, 1, 'x'.repeat(501))).status).toBe(400);
      expect((await call(anna, 'PATCH', `/bookmarks/${randomUUID()}`, {})).status).toBe(400);
      expect((await call(anna, 'GET', '/sessions?type=audiobook')).status).toBe(400);
      expect((await call(anna, 'GET', `/movie/${book}/bookmarks`)).status).toBe(400);
      const { id: kept } = (await bookmark(anna, book, 1, 'kept')).body;
      const heard = { ...session, listenedMs: SECOND };
      expect((await listen(anna, book, 1, { session: heard })).status).toBe(200);
      const nowhere = randomUUID();
      expect((await listen(anna, nowhere, 1)).status).toBe(404);
      expect((await bookmark(anna, nowhere, 1)).status).toBe(404);
      expect((await call(anna, 'GET', `/audiobook/${nowhere}/bookmarks`)).status).toBe(404);
      closed = ['audiobooks'];
      expect((await listen(anna, book, 1)).status).toBe(404);
      expect((await bookmark(anna, book, 1)).status).toBe(404);
      expect((await call(anna, 'GET', `/audiobook/${book}/bookmarks`)).status).toBe(404);
      expect(await sessionsOf(anna)).toEqual({ sessions: [], total: 0 });
      // Nor can what is there already be changed.
      expect((await call(anna, 'PATCH', `/bookmarks/${kept}`, { note: 'x' })).status).toBe(404);
      expect((await call(anna, 'DELETE', `/bookmarks/${kept}`)).status).toBe(404);
      expect((await call(anna, 'DELETE', `/sessions/${session.id}`)).status).toBe(404);
      closed = [];
      expect(await bookmarksOf(anna, book)).toMatchObject([{ note: 'kept' }]);
      expect((await sessionsOf(anna)).total).toBe(1);
    });

    it('is among what to continue while it is in progress', async () => {
      const book = await addAudiobook();
      const film = await addMovie();
      await listen(anna, book, HOUR * 0.85, { recordedAt: ago(20) });
      await watch(anna, ['movie', film], 0.5, ago(10));
      expect(await toContinue(anna)).toEqual(['Film', 'Emma']);
      expect(await toContinue(ben)).toEqual([]);
      // Played from here on, though it keeps its position.
      playedFrom = 80;
      await listen(anna, book, HOUR * 0.86, { recordedAt: ago(5) });
      expect(await toContinue(anna)).toEqual(['Film']);
      // Listened to again.
      await listen(anna, book, HOUR * 0.1, { recordedAt: ago(4) });
      expect(await toContinue(anna)).toEqual(['Emma', 'Film']);
      playedFrom = null;
      const flag = await notInterested(anna, 'audiobook', book);
      expect(await toContinue(anna)).toEqual(['Film']);
      await undo(anna, flag);
      hidden = ['audiobooks'];
      expect(await toContinue(anna)).toEqual(['Film']);
      hidden = [];
      await db.update(schema.libraryFiles).set({ goneAt: new Date() });
      expect(await toContinue(anna)).toEqual([]);
    });

    /** The titles on the page of the list, and how many there are on all pages. */
    const list = async (user: string, query: string) => {
      const { status, body } = await call<AudiobookListResponse>(
        ...([user, 'GET', `/audiobook-list/books?${query}`] as const),
      );
      expect(status).toBe(200);
      return [body.books.map(({ title }) => title), body.total];
    };

    it('stays played or in progress when the percentage changes', async () => {
      const ended = await addAudiobook('Ended');
      const again = await addAudiobook('Again');
      const now = async () => [
        (await list(anna, 'progress=played'))[0],
        (await list(anna, 'progress=inProgress'))[0],
        await toContinue(anna),
      ];
      playedFrom = 80;
      await listen(anna, ended, HOUR * 0.86, { recordedAt: ago(20) });
      await mark(anna, { type: 'audiobook', id: again }, true, { recordedAt: ago(30) });
      await listen(anna, again, HOUR * 0.6, { recordedAt: ago(10) });
      const before = [['Ended'], ['Again'], ['Again']];
      expect(await now()).toEqual(before);
      for (playedFrom of [95, null, 50]) expect(await now()).toEqual(before);

      // Undo puts back that it had ended, too.
      await undo(anna, await mark(anna, { type: 'audiobook', id: ended }, false));
      expect(await now()).toEqual(before);

      // From the next position on, the new one counts.
      await listen(anna, again, HOUR * 0.61, { recordedAt: ago(5) });
      expect(await now()).toEqual([['Again', 'Ended'], [], []]);
      playedFrom = 95;
      await listen(anna, ended, HOUR * 0.87);
      expect(await now()).toEqual([['Again'], ['Ended'], ['Ended']]);
    });

    it('is in progress when it is played again and its length is unknown', async () => {
      const book = await addAudiobook('Unread', null);
      await mark(anna, { type: 'audiobook', id: book }, true, { recordedAt: ago(30) });
      // Near the end of its first file, and then right at it.
      for (const [percent, positionMs, seconds] of [
        [80, 50_000, 20],
        [null, 60_000, 10],
      ] as const) {
        playedFrom = percent;
        await listen(anna, book, positionMs, { durationMs: 60_000, recordedAt: ago(seconds) });
        expect(await list(anna, 'progress=inProgress')).toEqual([['Unread'], 1]);
        expect(await list(anna, 'progress=played')).toEqual([[], 0]);
        expect(await toContinue(anna)).toEqual(['Unread']);
      }
    });

    it('is found by how far its user is, and sorted by it', async () => {
      const book: Record<string, string> = {};
      for (const title of ['Again', 'Done', 'Half', 'New', 'Reset', 'Third', 'Unknown']) {
        // eslint-disable-next-line security/detect-object-injection -- a name from the list above
        book[title] = await addAudiobook(title, title === 'Unknown' ? null : HOUR);
      }
      await mark(anna, { type: 'audiobook', id: book.Done! }, true, { recordedAt: ago(50) });
      await mark(anna, { type: 'audiobook', id: book.Again! }, true, { recordedAt: ago(90) });
      await listen(anna, book.Again!, HOUR / 10, { recordedAt: ago(40) });
      await listen(anna, book.Third!, HOUR / 3, { recordedAt: ago(30) });
      await listen(anna, book.Half!, HOUR / 2, { recordedAt: ago(60) });
      await listen(anna, book.Unknown!, HOUR / 2, { recordedAt: ago(70) });
      await listen(anna, book.Reset!, HOUR / 2, { recordedAt: ago(30) });
      await call(anna, 'POST', '/reset', { title: { type: 'audiobook', id: book.Reset! } });
      // What someone else listens to changes nothing.
      await listen(ben, book.New!, HOUR / 2);

      expect(await list(anna, 'progress=notStarted')).toEqual([['New', 'Reset'], 2]);
      expect(await list(anna, 'progress=inProgress')).toEqual([
        ...[['Again', 'Half', 'Third', 'Unknown'], 4],
      ]);
      expect(await list(anna, 'progress=played')).toEqual([['Done'], 1]);
      expect(await list(anna, 'progress=inProgress&limit=2&offset=1')).toEqual([
        ...[['Half', 'Third'], 4],
      ]);
      expect(await list(ben, 'progress=inProgress')).toEqual([['New'], 1]);
      expect(await list(anna, 'progress=inProgress&sort=listened.desc')).toEqual([
        ...[['Third', 'Again', 'Half', 'Unknown'], 4],
      ]);
      expect((await list(anna, 'sort=listened.asc'))[0]!).toEqual([
        ...['Unknown', 'Half', 'Done', 'Again', 'Third'],
        ...[book.New!, book.Reset!].sort().map((id) => (id === book.New ? 'New' : 'Reset')),
      ]);
      expect(await list(anna, 'progress=inProgress&sort=progress.desc')).toEqual([
        // The length of the last one is not known.
        ...[['Half', 'Third', 'Again', 'Unknown'], 4],
      ]);
      expect((await list(anna, 'sort=progress.desc&limit=2'))[0]).toEqual(['Done', 'Half']);

      playedFrom = 50;
      const near = await addAudiobook('Near');
      await listen(anna, near, HOUR * 0.5);
      // Still has its position, but counts as played.
      expect((await titleOf(anna, 'audiobook', near)).positionMs).toBe(HOUR / 2);
      expect(await list(anna, 'progress=played')).toEqual([['Done', 'Near'], 2]);
      expect((await call(anna, 'GET', '/audiobook-list/books?progress=half')).status).toBe(400);
    });

    it('survives a rescan, another folder name and better files', async () => {
      const [folder] = await db
        .insert(schema.rootFolders)
        .values({ moduleId: 'audiobooks', path: '/audiobooks' })
        .returning();
      const addFile = (path: string) =>
        db.insert(schema.libraryFiles).values({
          ...{ rootFolderId: folder!.id, module: 'audiobooks', path },
          ...{ size: 1, modifiedAt: LONG_AGO, inode: randomUUID(), device: '1' },
        });
      const scan = () =>
        createAudiobookScanStore(db).scanRootFolder(folder!.id, { subtitleFromFolder: false });
      await addFile('Jane Austen/Emma/emma.mp3');
      await scan();
      const [book] = await db.select().from(schema.audiobooks);
      const session = { id: randomUUID(), startedAt: ago(60), startPositionMs: 0, listenedMs: 5000 };
      await listen(anna, book!.id, 5000, { durationMs: HOUR, session });
      await bookmark(anna, book!.id, 4000, 'here');
      const everything = async () => [
        await titleOf(anna, 'audiobook', book!.id),
        await bookmarksOf(anna, book!.id),
        await sessionsOf(anna),
      ];
      const before = await everything();
      expect(before[0]).toMatchObject({ positionMs: 5000, hasFile: true });

      await scan();
      expect(await everything()).toEqual(before);
      // The library scan keeps the row of a file that moved.
      await db.update(schema.libraryFiles).set({ path: 'Jane Austen/Emma (1815)/emma.mp3' });
      await scan();
      expect(await db.select().from(schema.audiobooks)).toMatchObject([
        { id: book!.id, path: expect.stringContaining('1815') as string },
      ]);
      const renamed = await everything();
      expect(renamed.slice(0, 2)).toEqual(before.slice(0, 2));
      await db.update(schema.libraryFiles).set({ goneAt: new Date() });
      await addFile('Jane Austen/Emma (1815)/emma.m4b');
      await scan();
      expect(await db.select().from(schema.audiobooks)).toHaveLength(1);
      expect(await everything()).toEqual(renamed);
    });

    it('goes with the user, and with the book', async () => {
      const count = async () =>
        Promise.all(
          [
            ...[schema.titleProgress, schema.titleNotInterested],
            ...[schema.titleBookmarks, schema.listeningSessions],
          ].map((table) => db.$count(table)),
        );
      const fill = async (user: string, book: string) => {
        const session = { id: randomUUID(), startedAt: ago(60), startPositionMs: 0, listenedMs: 9 };
        await listen(user, book, 5000, { session });
        await bookmark(user, book, 4000);
        await notInterested(user, 'audiobook', book);
      };
      const book = await addAudiobook();
      await fill(anna, book);
      await fill(ben, book);
      expect(await count()).toEqual([2, 2, 2, 2]);
      await createUserStore(db).remove(anna);
      expect(await count()).toEqual([1, 1, 1, 1]);
      await db.delete(schema.audiobooks);
      expect(await count()).toEqual([0, 0, 0, 0]);
    });
  });

  it('goes with the user, and with the title', async () => {
    const [film, other] = [await addMovie('Film'), await addMovie('Other')];
    for (const user of [anna, ben]) {
      await watch(user, ['movie', film], 0.5);
      await watch(user, ['movie', other], 0.5);
      await notInterested(user, 'movie', film);
    }
    await createUserStore(db).remove(anna);
    const left = await db.select().from(schema.titleProgress);
    expect(left.map((row) => row.userId)).toEqual([ben, ben]);
    expect(await db.select().from(schema.titleNotInterested)).toHaveLength(1);
    await db.delete(schema.movies).where(eq(schema.movies.id, film));
    expect(await db.select().from(schema.titleProgress)).toHaveLength(1);
    expect(await db.select().from(schema.titleNotInterested)).toEqual([]);
    // A request of someone who was just deleted.
    expect((await watch(anna, ['movie', other], 0.6)).status).toBe(404);
  });

  it('keeps the progress of the episodes that stay when a match is replaced', async () => {
    const show = await addSeries('Show', { 1: ['1', '2', '!3'] });
    await watch(anna, show.episode('1x1'), 1, ago(10));
    await watch(anna, show.episode('1x2'), 0.5, ago(5));
    await notInterested(anna, 'series', show.id);
    const before = await seriesOf(anna, show.id);
    expect(await replaceSeriesTmdbId(db, show.id, 1, 2)).toEqual({
      ...{ status: 'replaced', purged: 1, retained: 2 },
    });
    expect(await seriesOf(anna, show.id)).toEqual(before);
  });
});
