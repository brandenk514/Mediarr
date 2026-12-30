/** The rules of #607 are half SQL, so this runs over HTTP against Postgres, as in CI. */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import cookieParser from 'cookie-parser';
import { eq, inArray, sql } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type MediarrDb } from '@mediarr/db';
import { createBooksImportStore, runBooksImport } from '@mediarr/module-books';
import { createMusicImportStore, runMusicImport } from '@mediarr/module-music';
import { replaceSeriesTmdbId } from '@mediarr/module-tv';
import type {
  ProgressContinueDto,
  ProgressLookupDto,
  ProgressSeriesDto,
  ProgressTitleDto,
  RootFolderModule,
} from '@mediarr/shared';
import { requireAuth } from '../auth/middleware.js';
import type { SessionStore } from '../auth/sessions.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createTitleStore } from '../titles/store.js';
import { createUserStore } from '../users/store.js';
import { progressRoutes } from './routes.js';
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
  let undos: Map<string, string>;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    const keys: SessionStore = {
      get: async (key) => undos.get(key) ?? null,
      set: async (key, value) => void undos.set(key, value),
      del: async (key) => void undos.delete(key),
    };
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use(
      '/progress',
      // The API token of a user is their id here; Ben is an admin.
      requireAuth(keys, async (userId) => ({
        ...{ userId, username: 'x', role: userId === ben ? 'admin' : 'user' },
        ...{ epoch: '0', createdAt: '' },
      })),
      progressRoutes(
        createProgressService({
          store: createProgressStore(db),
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
    undos = new Map();
    await db.delete(schema.users);
    await db.delete(schema.tvSeries);
    await db.delete(schema.movies);
    await db.delete(schema.musicArtists);
    await db.delete(schema.bookAuthors);
    await db.delete(schema.rootFolders);
    await db.delete(schema.mediaServers);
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

  /** A media server item, as the walker leaves it. */
  async function addItem(moduleId: 'books' | 'music', title: string, filePath: string) {
    const [mediaServer] = await db
      .insert(schema.mediaServers)
      .values({ name: 'Server', type: 'jellyfin', url: 'http://server' })
      .returning();
    const contentType = moduleId === 'books' ? 'book' : 'audio';
    const [library] = await db
      .insert(schema.mediaLibraries)
      .values({ mediaServerId: mediaServer!.id, externalId: '1', name: 'x', contentType, moduleId })
      .returning();
    const [item] = await db
      .insert(schema.mediaItems)
      .values({
        ...{ mediaLibraryId: library!.id, externalId: '1', contentType, title },
        details: { filePath, episodeNumber: 1 },
      })
      .returning();
    return item!.id;
  }
  const editItem = (id: string, set: Partial<typeof schema.mediaItems.$inferInsert>) =>
    db.update(schema.mediaItems).set(set).where(eq(schema.mediaItems.id, id));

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

    it('offers nothing to play that only a media server has, or whose file is gone', async () => {
      const show = await addSeries('Show', { 1: ['1', '2', '3'] });
      const film = await addMovie();
      const mediaItemId = await addItem('music', 'Item', '/there.mkv');
      const byServer = { mediaItemId, filePath: null, libraryFileId: null };
      await db.update(schema.tvEpisodes).set(byServer).where(
        inArray(
          schema.tvEpisodes.id,
          ['1x1', '1x2'].map((name) => show.episode(name)[1]),
        ),
      );
      await watch(anna, ['movie', film], 0.5, ago(20));
      await db.update(schema.movies).set({ mediaItemId }).where(eq(schema.movies.id, film));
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
        ['Film', false],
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

  describe('when an import finds the files to be of another title', () => {
    const books = () => db.select().from(schema.bookBooks);
    const path = '/books/Bram Stoker/Dracula/Bram Stoker - Dracula.epub';
    const read = (user: string, id: string, fraction: number, recordedAt: string) =>
      call(user, 'POST', '', { title: { type: 'book', id }, place: 'p', fraction, recordedAt });

    it('takes the progress in a book along', async () => {
      const item = await addItem('books', 'Dracula', path);
      const store = createBooksImportStore(db);
      await runBooksImport(store);
      const [old] = await books();
      await read(anna, old!.id, 0.6, ago(20));
      await notInterested(ben, 'book', old!.id);
      await editItem(item, { title: 'Dracula (Annotated)' });
      expect((await runBooksImport(store)).booksPruned).toBe(1);
      const [now] = await books();
      expect(now!.id).not.toBe(old!.id);
      expect(await titleOf(anna, 'book', now!.id)).toMatchObject({ place: 'p', progress: 0.6 });
      expect(await titleOf(ben, 'book', now!.id)).toMatchObject({ notInterested: true });
      expect(await toContinue(anna)).toEqual(['Dracula (Annotated)']);
    });

    it('takes it along from a book whose item was added again', async () => {
      await addItem('books', 'Dracula', path);
      const store = createBooksImportStore(db);
      await runBooksImport(store);
      const [old] = await books();
      await read(anna, old!.id, 0.6, ago(20));
      await db.delete(schema.mediaServers);
      await addItem('books', 'Dracula (Annotated)', path);
      expect((await runBooksImport(store)).booksPruned).toBe(1);
      expect(await toContinue(anna)).toEqual(['Dracula (Annotated)']);
    });

    it('keeps the newer progress of a user who has both', async () => {
      const item = await addItem('books', 'Dracula', path);
      const store = createBooksImportStore(db);
      await runBooksImport(store);
      const [old] = await books();
      const [other] = await db
        .insert(schema.bookBooks)
        .values({ authorId: old!.authorId, title: 'Dracula (Annotated)' })
        .returning();
      await read(anna, old!.id, 0.6, ago(20));
      await read(anna, other!.id, 0.1, ago(50));
      await read(ben, old!.id, 0.6, ago(50));
      await read(ben, other!.id, 0.1, ago(20));
      await editItem(item, { title: other!.title });
      await runBooksImport(store);
      expect((await books()).map((book) => book.id)).toEqual([other!.id]);
      expect(await titleOf(anna, 'book', other!.id)).toMatchObject({ progress: 0.6 });
      expect(await titleOf(ben, 'book', other!.id)).toMatchObject({ progress: 0.1 });
    });

    it('takes the marks of an album along', async () => {
      const item = await addItem('music', 'Taxman', '/music/Band - Old - 01 - Taxman.mp3');
      const store = createMusicImportStore(db);
      await runMusicImport(store);
      const [old] = await db.select().from(schema.musicAlbums);
      await mark(anna, { type: 'album', id: old!.id });
      await editItem(item, {
        details: { filePath: '/music/Band - New - 01 - Taxman.mp3', episodeNumber: 1 },
      });
      expect((await runMusicImport(store)).albumsPruned).toBe(1);
      const [now] = await db.select().from(schema.musicAlbums);
      expect(now!.title).toBe('New');
      expect(await titleOf(anna, 'album', now!.id)).toMatchObject({ played: true });
    });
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
