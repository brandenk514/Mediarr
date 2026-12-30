/** Which file belongs to a title is decided in SQL, so this needs Postgres, as in CI. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@mediarr/db';
import { createMusicLibraryStore } from '@mediarr/module-music';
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

  async function file(module: 'tv' | 'movies' | 'music', goneAt: Date | null = null, path = 'a') {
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
});
