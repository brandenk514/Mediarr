import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { createMovieAddStore } from '@mediarr/module-movies';
import { createTvAddStore } from '@mediarr/module-tv';
import { openTestDatabase } from './library-scan/test-stores.js';
import { createMovieManagementStore } from './movie-management/store.js';
import { createTvSeriesAdminStore } from './tv-series/store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const PAST = new Date('2020-01-01T00:00:00Z');

/** Removing a title that was added by mistake (#521) is SQL, so it runs against Postgres. */
describe.skipIf(databaseUrl === undefined)('removing a title', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let clientId: string;
  let rootFolderId: string;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    const [client] = await db
      .insert(schema.downloadClients)
      .values({ name: 'Client', type: 'qbittorrent', url: 'http://client' })
      .returning();
    clientId = client!.id;
    const [folder] = await db
      .insert(schema.rootFolders)
      .values({ moduleId: 'movies', path: '/media' })
      .returning();
    rootFolderId = folder!.id;
  }, 60_000);
  afterAll(() => database?.close());
  beforeEach(async () => {
    await db.delete(schema.movies);
    await db.delete(schema.tvSeries);
    await db.delete(schema.libraryFiles);
  });

  async function addFile({ gone = false, state = 'identified' as 'identified' | 'ignored' } = {}) {
    const [file] = await db
      .insert(schema.libraryFiles)
      .values({
        rootFolderId,
        module: 'movies',
        path: `${randomUUID()}.mkv`,
        size: 1,
        modifiedAt: PAST,
        inode: '1',
        device: '1',
        state,
        goneAt: gone ? PAST : null,
      })
      .returning();
    return file!.id;
  }
  const fileState = async (id: string) =>
    (await db.select().from(schema.libraryFiles).where(eq(schema.libraryFiles.id, id)))[0]?.state;

  const addGrab = (of: { movieId: string } | { seriesId: string }, status: 'sent' | 'imported' | 'failed') =>
    db.insert(schema.downloadGrabs).values({
      moduleId: 'movieId' in of ? 'movies' : 'tv',
      ...of,
      title: 'Release',
      downloadUrl: 'magnet:?xt=1',
      clientId,
      status,
    });

  async function addMovie(values: Partial<typeof schema.movies.$inferInsert> = {}) {
    const [movie] = await db
      .insert(schema.movies)
      .values({ tmdbId: 603, title: 'Movie', ...values })
      .returning();
    return movie!.id;
  }

  async function addSeries(episode: Partial<typeof schema.tvEpisodes.$inferInsert> = {}) {
    const [series] = await db
      .insert(schema.tvSeries)
      .values({ tmdbId: 1396, title: 'Series' })
      .returning();
    const [season] = await db
      .insert(schema.tvSeasons)
      .values({ seriesId: series!.id, seasonNumber: 1 })
      .returning();
    await db.insert(schema.tvEpisodes).values([
      { seasonId: season!.id, episodeNumber: '1' },
      { seasonId: season!.id, episodeNumber: '2', ...episode },
    ]);
    return series!.id;
  }

  describe('movies', () => {
    const remove = (id: string) => createMovieManagementStore(db).remove(id);
    const count = async () => (await db.select().from(schema.movies)).length;

    it('removes one without files, and its grab history', async () => {
      const id = await addMovie();
      await addGrab({ movieId: id }, 'failed');
      expect(await remove(id)).toBe('removed');
      expect(await count()).toBe(0);
      expect(await db.select().from(schema.downloadGrabs)).toEqual([]);
      expect(await remove(id)).toBe('not_found');
    });

    it('can be added again, and starts clean', async () => {
      const id = await addMovie({ monitored: false, lastWantedSearchAt: PAST });
      await remove(id);
      const added = await createMovieAddStore(db).insertTracked({
        tmdbId: 603,
        title: 'Movie',
        year: null,
        overview: null,
        posterUrl: null,
        backdropPath: null,
        collectionId: null,
        theatricalReleaseDate: null,
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      });
      expect(added!.id).not.toBe(id);
      const [movie] = await db.select().from(schema.movies);
      expect(movie).toMatchObject({ monitored: true, lastWantedSearchAt: null, filePath: null });
    });

    it('keeps one with a file', async () => {
      const id = await addMovie({ filePath: '/media/a.mkv', libraryFileId: await addFile() });
      expect(await remove(id)).toBe('has_file');
      expect(await count()).toBe(1);
    });

    it('keeps one whose main file is gone but has another version', async () => {
      const id = await addMovie({
        filePath: '/media/a.mkv',
        libraryFileId: await addFile({ gone: true }),
      });
      await db.insert(schema.movieVersions).values({ movieId: id, libraryFileId: await addFile() });
      expect(await remove(id)).toBe('has_file');
    });

    it('keeps one with a running download', async () => {
      const id = await addMovie();
      await addGrab({ movieId: id }, 'sent');
      expect(await remove(id)).toBe('download_running');
      expect(await count()).toBe(1);
      expect(await db.select().from(schema.downloadGrabs)).toHaveLength(1);
    });

    it('identifies files that are gone again if they come back, but not ignored ones', async () => {
      const main = await addFile({ gone: true });
      const version = await addFile({ gone: true });
      const ignored = await addFile({ gone: true, state: 'ignored' });
      const id = await addMovie({ filePath: '/media/a.mkv', libraryFileId: main });
      await db.insert(schema.movieVersions).values([
        { movieId: id, libraryFileId: version },
        { movieId: id, libraryFileId: ignored },
      ]);
      expect(await remove(id)).toBe('removed');
      expect(await Promise.all([main, version, ignored].map(fileState))).toEqual([
        'new',
        'new',
        'ignored',
      ]);
    });

    it('sees a file that is linked while it waits', async () => {
      const id = await addMovie();
      let removal: Promise<string> | undefined;
      await db.transaction(async (tx) => {
        await tx
          .update(schema.movies)
          .set({ filePath: '/media/a.mkv' })
          .where(eq(schema.movies.id, id));
        removal = remove(id);
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      expect(await removal).toBe('has_file');
    });
  });

  describe('series', () => {
    const remove = (id: string) => createTvSeriesAdminStore(db).remove(id);
    const count = async () => (await db.select().from(schema.tvSeries)).length;

    it('removes one without files, with its episodes and grab history', async () => {
      const id = await addSeries();
      await addGrab({ seriesId: id }, 'failed');
      expect(await remove(id)).toBe('removed');
      expect(await count()).toBe(0);
      expect(await db.select().from(schema.tvEpisodes)).toEqual([]);
      expect(await db.select().from(schema.downloadGrabs)).toEqual([]);
      expect(await remove(id)).toBe('not_found');
    });

    it('can be added again, and starts clean', async () => {
      const id = await addSeries();
      await remove(id);
      expect(await createTvAddStore(db).findByTmdbId(1396)).toBeNull();
      await addSeries();
      expect(await count()).toBe(1);
    });

    it('keeps one with a file for any episode', async () => {
      const id = await addSeries({ filePath: '/tv/2.mkv' });
      expect(await remove(id)).toBe('has_file');
      expect(await db.select().from(schema.tvEpisodes)).toHaveLength(2);
    });

    it('removes one whose only file is gone, and forgets that file', async () => {
      const file = await addFile({ gone: true });
      const id = await addSeries({ filePath: '/tv/2.mkv', libraryFileId: file });
      expect(await remove(id)).toBe('removed');
      expect(await fileState(file)).toBe('new');
    });

    it('keeps one with a running download', async () => {
      const id = await addSeries();
      await addGrab({ seriesId: id }, 'sent');
      expect(await remove(id)).toBe('download_running');
      expect(await count()).toBe(1);
    });

    it('sees a file that is linked while it waits', async () => {
      const id = await addSeries();
      let removal: Promise<string> | undefined;
      await db.transaction(async (tx) => {
        await tx.update(schema.tvEpisodes).set({ filePath: '/tv/1.mkv' });
        removal = remove(id);
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      expect(await removal).toBe('has_file');
    });
  });
});
