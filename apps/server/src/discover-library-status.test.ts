import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@mediarr/db';
import { createLibraryStatusStore, type LibraryStatusStore } from '@mediarr/module-discover';
import { openTestDatabase } from './library-scan/test-stores.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const NOW = new Date('2026-12-29T12:00:00Z');
const PAST = new Date('2020-01-01T00:00:00Z');
const FUTURE = new Date('2027-02-01T00:00:00Z');

/** The library statuses of Discover (#341) are SQL, so they run against Postgres. */
describe.skipIf(databaseUrl === undefined)('createLibraryStatusStore', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let store: LibraryStatusStore;
  let goneFileId: string;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    store = createLibraryStatusStore(database.db);
    const [folder] = await database.db
      .insert(schema.rootFolders)
      .values({ moduleId: 'movies', path: '/movies' })
      .returning();
    const [gone] = await database.db
      .insert(schema.libraryFiles)
      .values({
        rootFolderId: folder!.id,
        module: 'movies',
        path: 'gone.mkv',
        size: 1,
        modifiedAt: PAST,
        inode: '1',
        device: '1',
        goneAt: PAST,
      })
      .returning();
    goneFileId = gone!.id;
  }, 60_000);
  afterAll(() => database?.close());

  const statusOf = async (type: 'movie' | 'series', ids: number[]) =>
    Object.fromEntries(
      [...(await store.statuses(type, ids, NOW))].map(([id, { status }]) => [id, status]),
    );

  it('tells the movies apart', async () => {
    const rows = await database.db
      .insert(schema.movies)
      .values([
        { tmdbId: 1, title: 'With a file', filePath: '/movies/a.mkv' },
        { tmdbId: 2, title: 'Out, no file', digitalReleaseDate: '2020-01-01' },
        { tmdbId: 3, title: 'Not out yet', digitalReleaseDate: '2027-02-01' },
        { tmdbId: 4, title: 'File gone', filePath: '/movies/gone.mkv', libraryFileId: goneFileId },
        { tmdbId: null, title: 'Never identified', filePath: '/movies/b.mkv' },
      ])
      .returning();
    expect(await statusOf('movie', [1, 2, 3, 4, 5])).toEqual({
      1: 'available',
      2: 'missing',
      3: 'not_released',
      4: 'missing',
    });
    expect((await store.statuses('movie', [1], NOW)).get(1)!.libraryId).toBe(rows[0]!.id);
    expect(await statusOf('series', [1, 2])).toEqual({});
    expect(await statusOf('movie', [])).toEqual({});
  });

  it('says what is requested, unless the library has it', async () => {
    const [user] = await database.db
      .insert(schema.users)
      .values({ username: 'anna', passwordHash: 'x' })
      .returning();
    await database.db.insert(schema.movies).values({ tmdbId: 23, title: 'Requested and added' });
    await database.db.insert(schema.mediaRequests).values(
      ([['20', 'pending'], ['21', 'approved'], ['22', 'declined'], ['23', 'pending']] as const).map(
        ([providerId, status]) => ({
          ...{ module: 'movies' as const, providerId, status, title: 'Movie' },
          requestedBy: user!.id,
        }),
      ),
    );
    expect(await statusOf('movie', [20, 21, 22, 23])).toEqual({ 20: 'requested', 23: 'missing' });
    expect((await store.statuses('movie', [20], NOW)).get(20)!.libraryId).toBeNull();
    expect(await statusOf('series', [20])).toEqual({});
  });

  type Episode = [season: number, airDate: Date | null, filePath?: string];
  async function addSeries(
    tmdbId: number,
    episodes: Episode[],
    firstAiredAt: Date | null = null,
  ): Promise<void> {
    const [series] = await database.db
      .insert(schema.tvSeries)
      .values({ tmdbId, title: `Series ${tmdbId}`, firstAiredAt })
      .returning();
    for (const [index, [seasonNumber, airDate, filePath]] of episodes.entries()) {
      const [season] = await database.db
        .insert(schema.tvSeasons)
        .values({ seriesId: series!.id, seasonNumber })
        .onConflictDoUpdate({
          target: [schema.tvSeasons.seriesId, schema.tvSeasons.seasonNumber],
          set: { seasonNumber },
        })
        .returning();
      await database.db.insert(schema.tvEpisodes).values({
        seasonId: season!.id,
        episodeNumber: String(index + 1),
        airDate,
        filePath,
        monitored: false,
      });
    }
  }

  it('tells the series apart', async () => {
    await addSeries(1, [[1, PAST, '/a'], [2, PAST, '/b'], [2, FUTURE]]);
    await addSeries(2, [[1, PAST, '/a'], [2, PAST]]);
    await addSeries(3, [[1, PAST], [1, FUTURE]]);
    await addSeries(4, [[1, FUTURE]]);
    // Specials count neither way, nor does an episode without a date.
    await addSeries(5, [[0, PAST], [1, PAST, '/a'], [1, null]]);
    await addSeries(6, [[0, PAST, '/special'], [1, PAST]]);
    await addSeries(7, []);
    // On the disk before TMDB has a date for it.
    await addSeries(8, [[1, null, '/a']]);
    // Announced: TMDB has the date of the series before those of its episodes.
    await addSeries(10, [], FUTURE);
    await addSeries(11, [[1, null]], FUTURE);
    await addSeries(12, [[1, null]]);
    await addSeries(13, [[1, null]], PAST);
    expect(await statusOf('series', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])).toEqual({
      1: 'available',
      2: 'partly_available',
      3: 'missing',
      4: 'not_released',
      5: 'available',
      6: 'missing',
      7: 'missing',
      8: 'available',
      10: 'not_released',
      11: 'not_released',
      12: 'not_released',
      13: 'missing',
    });
  });
});
