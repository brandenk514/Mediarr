/** Which file belongs to a title is decided in SQL, so this needs Postgres, as in CI. */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@mediarr/db';
import { createMusicLibraryStore } from '@mediarr/module-music';
import { createTvSeriesStore } from '@mediarr/module-tv';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createPlaybackStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const FACTS = { size: 5_000_000_000, modifiedAt: new Date(1_700_000_000_123), inode: '7', device: '1' };

describe.skipIf(databaseUrl === undefined)('createPlaybackStore', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  async function file(module: 'tv' | 'movies' | 'music' | 'audiobooks', goneAt: Date | null = null, path = 'a') {
    const [folder] = await database.db
      .insert(schema.rootFolders)
      .values({ moduleId: module, path: `/${module}-${String(goneAt !== null)}${path === 'a' ? '' : `-${path}`}` })
      .returning();
    const [row] = await database.db
      .insert(schema.libraryFiles)
      .values({ rootFolderId: folder!.id, module, path: `${path}/b`, goneAt, ...FACTS })
      .returning();
    return row!.id;
  }

  it('lists the audio files of an audiobook in the order they play, and its chapters', async () => {
    const { db } = database;
    const store = createPlaybackStore(db);
    const [book] = await db.insert(schema.audiobooks).values({ title: 'Book', lockedFields: ['chapters'] }).returning();
    const [other] = await db.insert(schema.audiobooks).values({ title: 'Other' }).returning();
    const at = new Date();
    const add = async (path: string, playOrder: number | null, more = {}) => {
      const libraryFileId = await file('audiobooks', null, path);
      await db.insert(schema.audiobookFiles).values({
        ...{ bookId: book!.id, libraryFileId, role: 'audio' as const, playOrder },
        ...more,
      });
      return libraryFileId;
    };
    await add('x-unsorted', null);
    await add('b-second', 2);
    const gone = await add('c-third', 3);
    await add('z-first', 1);
    await add('cover', null, { role: 'cover' });
    await add('elsewhere', 1, { bookId: other!.id });
    await db
      .update(schema.libraryFiles)
      .set({ goneAt: at, missingSince: at })
      .where(eq(schema.libraryFiles.id, gone));
    await db.insert(schema.audiobookChapters).values([
      { bookId: book!.id, chapterOrder: 2, startMs: 10, endMs: 20, title: null, source: 'file' },
      { bookId: book!.id, chapterOrder: 1, startMs: 0, endMs: 10, title: 'One' },
    ]);

    const found = await store.audiobook(book!.id);
    expect(found).toMatchObject({ title: 'Book', chaptersLocked: true });
    expect(
      found?.files.map(({ path, gone, goneAt, missingSince }) => [path, gone, goneAt, missingSince]),
    ).toEqual([
      ['z-first/b', false, null, null],
      ['b-second/b', false, null, null],
      ['c-third/b', true, at, at],
      ['x-unsorted/b', false, null, null],
    ]);
    expect(found?.files[0]?.firstSeenAt).toBeInstanceOf(Date);
    expect(found?.chapters).toEqual([
      { title: 'One', startMs: 0, endMs: 10, source: null },
      { title: null, startMs: 10, endMs: 20, source: 'file' },
    ]);
    await expect(store.audiobook('00000000-0000-4000-8000-000000000000')).resolves.toBeNull();
  });

  it('finds the file of a movie, an episode and a track', async () => {
    const { db } = database;
    const store = createPlaybackStore(db);

    const [movie] = await db
      .insert(schema.movies)
      .values({ title: 'Film', libraryFileId: await file('movies') })
      .returning();
    await expect(store.files('movie', movie!.id)).resolves.toMatchObject([
      { rootPath: '/movies-false', path: 'a/b', gone: false, ...FACTS },
    ]);

    const [series] = await db.insert(schema.tvSeries).values({ title: 'Show' }).returning();
    const [season] = await db
      .insert(schema.tvSeasons)
      .values({ seriesId: series!.id, seasonNumber: 1 })
      .returning();
    const [episode] = await db
      .insert(schema.tvEpisodes)
      .values({ seasonId: season!.id, episodeNumber: '1', libraryFileId: await file('tv', new Date()) })
      .returning();
    await expect(store.files('episode', episode!.id)).resolves.toMatchObject([{ gone: true }]);

    const [artist] = await db.insert(schema.musicArtists).values({ name: 'Band' }).returning();
    const [album] = await db
      .insert(schema.musicAlbums)
      .values({ artistId: artist!.id, title: 'Album' })
      .returning();
    const [track] = await db
      .insert(schema.musicTracks)
      .values({ albumId: album!.id, libraryFileId: await file('music') })
      .returning();
    await expect(store.files('track', track!.id)).resolves.toHaveLength(1);
    // The album's own list agrees, also about a file that is gone (#613).
    await db.insert(schema.musicTracks).values([
      { albumId: album!.id, trackNumber: 2, libraryFileId: await file('music', new Date()) },
      { albumId: album!.id, trackNumber: 3, filePath: '/media/synced.flac' },
      { albumId: album!.id, trackNumber: 1, libraryFileId: await file('music', null, 'c') },
    ]);
    const detail = await createMusicLibraryStore(db).getAlbumWithTracks(album!.id);
    expect(detail?.tracks.map(({ trackNumber, canPlay }) => [trackNumber, canPlay])).toEqual([
      [1, true],
      [2, false],
      [3, false],
      [null, true],
    ]);
    // The id of a track is not the id of a movie.
    await expect(store.files('movie', track!.id)).resolves.toBeNull();
  });

  it('tells a title without a file from no title', async () => {
    const store = createPlaybackStore(database.db);
    const [movie] = await database.db.insert(schema.movies).values({ title: 'None' }).returning();
    await expect(store.files('movie', movie!.id)).resolves.toEqual([]);
    await expect(store.files('movie', '00000000-0000-4000-8000-000000000001')).resolves.toBeNull();
  });

  describe('the next episode (#612)', () => {
    /** `{ 1: ['1', '!2'] }` is season 1, whose second episode has no file. */
    async function show(seasons: Record<number, string[]>) {
      const { db } = database;
      const [series] = await db.insert(schema.tvSeries).values({ title: 'Show' }).returning();
      const [folder] = await db
        .insert(schema.rootFolders)
        .values({ moduleId: 'tv', path: `/${series!.id}` })
        .returning();
      const ids = new Map<string, string>();
      for (const [seasonNumber, episodes] of Object.entries(seasons)) {
        const [season] = await db
          .insert(schema.tvSeasons)
          .values({ seriesId: series!.id, seasonNumber: Number(seasonNumber) })
          .returning();
        for (const text of episodes) {
          const [mark, episodeNumber = ''] = /^([!?]?)(.*)$/.exec(text)!.slice(1);
          const values = { rootFolderId: folder!.id, module: 'tv' as const, ...FACTS };
          const path = `${seasonNumber}x${episodeNumber}`;
          const goneAt = mark === '?' ? new Date() : null;
          const files =
            mark === '!'
              ? []
              : await db.insert(schema.libraryFiles).values({ ...values, path, goneAt }).returning();
          const [episode] = await db
            .insert(schema.tvEpisodes)
            .values({ seasonId: season!.id, episodeNumber, libraryFileId: files[0]?.id ?? null })
            .returning();
          ids.set(path, episode!.id);
        }
      }
      const id = (name: string) => ids.get(name)!;
      return {
        id,
        seriesId: series!.id,
        /** Such as `2x1`, and how many it skips. */
        async after(name: string) {
          const next = await createPlaybackStore(db).nextEpisode(id(name));
          const { episode, skipped } = next!;
          return [episode && `${episode.seasonNumber}x${episode.episodeNumber}`, skipped];
        },
      };
    }

    it('goes by number and across seasons, without the specials', async () => {
      const { after } = await show({ 2: ['1'], 0: ['1', '2'], 1: ['10', '2', '1', '3-4'] });
      expect(await after('1x1')).toEqual(['1x2', 0]);
      expect(await after('1x2')).toEqual(['1x3-4', 0]);
      expect(await after('1x3-4')).toEqual(['1x10', 0]);
      expect(await after('1x10')).toEqual(['2x1', 0]);
      expect(await after('2x1')).toEqual([null, 0]);
      expect(await after('0x1')).toEqual([null, 0]);
    });

    it('skips and counts those without a file, or whose file is gone', async () => {
      const { after } = await show({ 1: ['1', '!2', '?3'], 2: ['!1', '2', '!3'] });
      expect(await after('1x1')).toEqual(['2x2', 3]);
      expect(await after('2x2')).toEqual([null, 0]);
    });

    it('plays what the list of a season says can play', async () => {
      const { id, seriesId } = await show({ 1: ['1', '!2', '?3'] });
      const rows = await createTvSeriesStore(database.db).listSeasonEpisodes(seriesId, 1, new Date());
      expect(new Map(rows.map((row) => [row.episodeId, row.canPlay]))).toEqual(
        new Map([[id('1x1'), true], [id('1x2'), false], [id('1x3'), false]]),
      );
    });

    it('takes the episodes of one file as one', async () => {
      const { id, after } = await show({ 1: ['1', '2', '3'] });
      const first = await createPlaybackStore(database.db).files('episode', id('1x1'));
      await database.db
        .update(schema.tvEpisodes)
        .set({ libraryFileId: first![0]!.id })
        .where(eq(schema.tvEpisodes.id, id('1x2')));
      expect(await after('1x1')).toEqual(['1x3', 0]);
    });

    it('knows no episode by the id of something else', async () => {
      const store = createPlaybackStore(database.db);
      await expect(store.nextEpisode('00000000-0000-4000-8000-000000000001')).resolves.toBeNull();
    });
  });
});
