import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import { createLibraryStatusStore } from '@mediarr/module-discover';
import {
  createTvCalendarStore,
  createTvRefreshStore,
  runTvMetadataRefresh,
  type TvMetadataProvider,
} from '@mediarr/module-tv';
import { openTestDatabase } from './library-scan/test-stores.js';
import { createTvSeriesAdminStore } from './tv-series/store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const NOW = new Date('2026-12-29T12:00:00Z');
const TMDB_ID = 1396;

/** The refresh also tracks the episodes of unmonitored series, for Discover (#341). */
describe.skipIf(databaseUrl === undefined)('the episodes of an unmonitored series', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  const episode = (seasonNumber: number, episodeNumber: number, airDate: string) => ({
    seasonNumber,
    episodeNumber,
    title: null,
    overview: null,
    airDate,
    stillUrl: null,
  });
  const EPISODES = [
    episode(0, 1, '2026-12-01'),
    episode(1, 1, '2020-01-01'),
    episode(2, 1, '2026-12-01'),
    episode(2, 2, '2027-01-05'),
  ];
  const provider: TvMetadataProvider = {
    searchSeries: async () => [],
    getSeries: async (tmdbId) => ({
      tmdbId,
      title: 'Series',
      overview: null,
      posterUrl: null,
      backdropUrl: null,
      backdropPath: null,
      firstAiredAt: '2020-01-01',
      status: null,
      network: null,
      seasons: [0, 1, 2].map((seasonNumber) => ({ seasonNumber, episodeCount: 1 })),
    }),
    getSeasonEpisodes: async (_tmdbId, seasonNumber) =>
      EPISODES.filter((row) => row.seasonNumber === seasonNumber),
  };

  it('count for Discover, and are only looked for once it is monitored', async () => {
    const { db } = database;
    const [series] = await db
      .insert(schema.tvSeries)
      .values({ tmdbId: TMDB_ID, title: 'Series', monitored: false })
      .returning();
    const [season] = await db
      .insert(schema.tvSeasons)
      .values({ seriesId: series!.id, seasonNumber: 1 })
      .returning();
    await db
      .insert(schema.tvEpisodes)
      .values({ seasonId: season!.id, episodeNumber: '1', filePath: '/tv/1.mkv' });

    const discover = createLibraryStatusStore(db);
    const status = async () =>
      (await discover.statuses('series', [TMDB_ID], NOW)).get(TMDB_ID)!.status;
    const calendar = createTvCalendarStore(db);
    const inCalendar = async () =>
      (
        await calendar.listEpisodesInWindow(new Date('2019-01-01'), new Date('2028-01-01'))
      ).map((row) => `${row.seasonNumber}x${row.episodeNumber}`);
    const monitored = async () =>
      Object.fromEntries(
        (
          await db
            .select({
              season: schema.tvSeasons.seasonNumber,
              number: schema.tvEpisodes.episodeNumber,
              monitored: schema.tvEpisodes.monitored,
            })
            .from(schema.tvEpisodes)
            .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        ).map((row) => [`${row.season}x${row.number}`, row.monitored]),
      );

    expect(await status()).toBe('available');
    await runTvMetadataRefresh(createTvRefreshStore(db), provider);
    expect(await status()).toBe('partly_available');
    expect(await monitored()).toEqual({ '0x1': false, '1x1': true, '2x1': false, '2x2': false });
    expect(await calendar.countMissingEpisodes(NOW)).toBe(0);
    expect((await inCalendar()).sort()).toEqual(['0x1', '1x1']);

    const admin = createTvSeriesAdminStore(db);
    expect(await admin.setMonitored(series!.id, true)).toBe(true);
    expect(await monitored()).toEqual({ '0x1': false, '1x1': true, '2x1': true, '2x2': true });
    expect(await calendar.countMissingEpisodes(NOW)).toBe(1);
    expect((await inCalendar()).sort()).toEqual(['0x1', '1x1', '2x1', '2x2']);

    // Now that the series is monitored, a new episode is as well.
    EPISODES.push(episode(2, 3, '2027-01-12'));
    await runTvMetadataRefresh(createTvRefreshStore(db), provider);
    expect((await monitored())['2x3']).toBe(true);
  });
});
