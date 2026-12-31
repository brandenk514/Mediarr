/**
 * Identifying TV files (issue #641) against Postgres and a stand-in for TMDB
 * that only knows the addresses in its documentation. Half of the rules are in
 * SQL, so this needs TEST_DATABASE_URL, as in CI.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import {
  createTmdbClient,
  createTvIdentifier,
  createTvIdentifyStore,
  createTvImportStore,
  runTvImport,
  type TvSeriesNfo,
} from '@mediarr/module-tv';
import type { Logger } from '../lib/logger.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { runLibraryIdentify } from './job.js';
import { parseSeriesIds } from './names.js';
import { createLibraryIdentifyStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

interface TmdbSeries {
  id: number;
  name: string;
  original?: string;
  aired: string;
  country?: string;
  tvdb?: string;
  /** Air dates by season; an empty one is unknown. */
  seasons?: Record<number, string[]>;
}

const days = (first: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(first) + index * 86_400_000).toISOString().slice(0, 10),
  );

const TMDB: TmdbSeries[] = [
  { id: 1, name: 'Battlestar Galactica', aired: '1978-09-17' },
  { id: 2, name: 'Battlestar Galactica', aired: '2004-10-18' },
  { id: 3, name: 'The Office', aired: '2005-03-24', country: 'US' },
  { id: 4, name: 'The Office', aired: '2001-07-09', country: 'GB' },
  { id: 5, name: 'Bluey', aired: '2018-10-01', country: 'AU' },
  { id: 6, name: 'Kids', aired: '1995-01-01' },
  { id: 7, name: 'Doctor Who', aired: '2005-03-26', tvdb: '78804' },
  { id: 8, name: 'Money Heist', original: 'La casa de papel', aired: '2017-05-02' },
  {
    id: 9,
    name: 'The Daily Show',
    aired: '1996-07-22',
    seasons: { 0: ['2024-03-15'], 28: days('2023-01-02', 150), 29: days('2024-01-01', 150) },
  },
  {
    id: 10,
    name: 'Attack on Titan',
    aired: '2013-04-07',
    seasons: { 0: ['2013-05-01'], 1: days('2013-04-07', 25), 2: days('2017-04-01', 12) },
  },
  { id: 11, name: 'Cowboy Bebop', aired: '1998-04-03', seasons: { 0: [''], 1: days('1998-04-03', 26) } },
  { id: 12, name: 'Space 1999', aired: '1975-09-04' },
];

function tmdb() {
  const calls: string[] = [];
  let down = false;
  const hit = (series: TmdbSeries) => ({
    id: series.id,
    name: series.name,
    original_name: series.original ?? series.name,
    first_air_date: series.aired,
    origin_country: series.country === undefined ? [] : [series.country],
  });
  const answer = (url: URL): unknown => {
    const [, , kind, id, part, season] = url.pathname.split('/');
    if (kind === 'search' && id === 'tv') {
      const words = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
      const wanted = words(url.searchParams.get('query') ?? '');
      const year = url.searchParams.get('first_air_date_year');
      const results = TMDB.filter(
        (series) =>
          (year === null || series.aired.startsWith(year)) &&
          wanted.every((word) => words(`${series.name} ${series.original ?? ''}`).includes(word)),
      );
      return { page: 1, results: results.map(hit) };
    }
    if (kind === 'find' && url.searchParams.get('external_source') === 'tvdb_id') {
      return { movie_results: [], tv_results: TMDB.filter(({ tvdb }) => tvdb === id).map(hit) };
    }
    const series = kind === 'tv' ? TMDB.find((one) => String(one.id) === id) : undefined;
    if (series === undefined) return undefined;
    const seasons = Object.entries(series.seasons ?? { 1: days(series.aired, 10) });
    if (part === undefined) {
      return {
        ...hit(series),
        seasons: seasons.map(([number, episodes]) => ({
          season_number: Number(number),
          episode_count: episodes.length,
        })),
      };
    }
    const episodes = part === 'season' ? seasons.find(([number]) => number === season)?.[1] : undefined;
    return episodes && {
      episodes: episodes.map((air_date, index) => ({ episode_number: index + 1, name: 'x', air_date })),
    };
  };
  const provider = createTmdbClient({
    apiKey: 'test-key',
    minRequestIntervalMs: 0,
    fetchImpl: async (address) => {
      const url = new URL(address);
      calls.push(url.pathname);
      if (down) throw new TypeError('fetch failed');
      const body = answer(url);
      return { status: body === undefined ? 404 : 200, json: async () => body ?? {} };
    },
  });
  return { provider, calls, goDown: () => (down = true), comeBack: () => (down = false) };
}

describe.skipIf(databaseUrl === undefined)('identifying TV files (#641)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let rootFolderId: string;
  let service: ReturnType<typeof tmdb>;
  const { libraryFiles, mediaItems, rootFolders, tvEpisodes, tvSeasons, tvSeries } = schema;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());
  beforeEach(async () => {
    const { db } = database;
    await db.delete(tvSeries);
    await db.delete(rootFolders);
    await db.delete(schema.mediaServers);
    rootFolderId = await rootFolder('/media/tv');
    service = tmdb();
  });

  async function rootFolder(path: string): Promise<string> {
    const [row] = await database.db.insert(rootFolders).values({ moduleId: 'tv', path }).returning();
    return row!.id;
  }

  async function add(paths: string[], folder = rootFolderId): Promise<void> {
    await database.db.insert(libraryFiles).values(
      paths.map((path) => ({
        rootFolderId: folder,
        module: 'tv' as const,
        path,
        size: 1,
        modifiedAt: new Date(),
        inode: '7',
        device: '1',
      })),
    );
  }

  const setGone = (path: string, goneAt: Date | null) =>
    database.db.update(libraryFiles).set({ goneAt }).where(eq(libraryFiles.path, path));

  function run({ key = true, nfo = {} }: { key?: boolean; nfo?: Record<string, Partial<TvSeriesNfo>> } = {}) {
    return runLibraryIdentify({
      store: createLibraryIdentifyStore(database.db),
      movieIdentify: () => Promise.reject(new Error('no movies here')),
      tvIdentify: createTvIdentifier({
        store: createTvIdentifyStore(database.db),
        provider: key ? service.provider : null,
        parseIds: parseSeriesIds,
        readNfo: async (_, folder) => {
          const facts = new Map(Object.entries(nfo)).get(folder);
          return facts === undefined
            ? null
            : { tmdbId: null, imdbId: null, tvdbId: null, title: null, year: null, ...facts };
        },
      }),
      bookIdentify: () => Promise.reject(new Error('no books here')),
      musicIdentify: () => Promise.reject(new Error('no music here')),
      promoteVersions: async () => 0,
      onModuleDone: async () => {},
      readNfo: async () => null,
      readBook: async () => ({ sidecar: null, file: null, fileStatus: 'ok' }),
      readMusic: async () => ({ tags: null }),
      logger: { info: vi.fn(), warn: vi.fn() } as unknown as Pick<Logger, 'info' | 'warn'>,
      signal: new AbortController().signal,
    });
  }

  /** What each file became: `tmdb id or title: SxE …`, or its reason. */
  async function result(): Promise<Record<string, string>> {
    const rows = await database.db
      .select()
      .from(libraryFiles)
      .leftJoin(tvEpisodes, eq(tvEpisodes.libraryFileId, libraryFiles.id))
      .leftJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
      .leftJoin(tvSeries, eq(tvSeries.id, tvSeasons.seriesId))
      .orderBy(libraryFiles.path, tvEpisodes.episodeNumber);
    const files = new Map<string, string>();
    for (const row of rows) {
      const { path, state, reason } = row.library_files;
      const series = row.tv_series;
      const before = files.get(path) ?? `${series?.tmdbId ?? series?.title}:`;
      files.set(
        path,
        series === null
          ? (reason ?? state)
          : `${before} ${row.tv_seasons!.seasonNumber}x${row.tv_episodes!.episodeNumber}`,
      );
    }
    return Object.fromEntries(files);
  }

  async function expectResult(expected: Record<string, string>, options?: Parameters<typeof run>[0]) {
    await add(Object.keys(expected));
    await run(options);
    expect(await result()).toEqual(expected);
  }

  it('reads the usual layouts', () =>
    expectResult({
      'Bluey (2018)/Season 01/Bluey - S01E01-E02 - Pilot.mkv': '5: 1x1 1x2',
      'Bluey (2018)/Season 01/Bluey - 1x03.mkv': '5: 1x3',
      'Bluey (2018)/Specials/Bluey - S00E01.mkv': '5: 0x1',
      'Bluey (2018)/Specials/02 - Extra.mkv': '5: 0x2',
      // TMDB does not know this one: it stays an episode without details.
      'Bluey (2018)/Season 09/Bluey - S09E99.mkv': '5: 9x99',
      'Bluey (2018)/Season 01/notes.mkv': 'no_episode_number',
    }));

  it('guesses the series of a file whose episode it does not know', async () => {
    await expectResult({ 'Bluey (2018)/Season 01/notes.mkv': 'no_episode_number' });
    const [file] = await database.db.select().from(libraryFiles);
    expect(file?.candidates).toMatchObject([{ title: 'Bluey', tmdbId: 5 }]);
  });

  it('tells series with one name apart by year, country, and folder', () =>
    expectResult({
      'Battlestar Galactica (1978)/S01E01.mkv': '1: 1x1',
      'Battlestar Galactica (2003)/S01E01.mkv': '2: 1x1',
      'Battlestar Galactica (2015)/S01E01.mkv': 'no_clear_match',
      'Battlestar Galactica/S01E01.mkv': 'no_clear_match',
      'Battlestar Galactica/Battlestar.Galactica.1978.S01E02.mkv': '1: 1x2',
      'Battlestar Galactica/Battlestar.Galactica.2004.S01E02.mkv': '2: 1x2',
      'The Office (US)/S01E01.mkv': '3: 1x1',
      'The.Office.UK.S01E01.720p.HDTV.mkv': '4: 1x1',
      'Space/S01E01.mkv': 'no_clear_match',
      'Space 1999/S01E01.mkv': '12: 1x1',
    }));

  it('goes by the file when the folder is no series', () =>
    expectResult({
      'Kids/Bluey S01E01.mkv': '5: 1x1',
      'Kids/Unknown S01E01.mkv': 'no_clear_match',
      'Money Heist (2017)/La.Casa.de.Papel.S01E01.mkv': '8: 1x1',
      'La casa de papel/S01E02.mkv': '8: 1x2',
      'Bluey/Season 1/blu.s01e02.mkv': '5: 1x2',
    }));

  it('puts an id in the folder and tvshow.nfo before the names', () =>
    expectResult(
      {
        'Dr Who {tvdb-78804}/S01E01.mkv': '7: 1x1',
        'BG [tmdbid-1]/S01E01.mkv': '1: 1x1',
        'BG2/bsg.S01E02.mkv': '2: 1x2',
        // An id that TMDB does not know says nothing.
        'Bluey {tmdb-999}/S01E01.mkv': '5: 1x1',
      },
      { nfo: { BG2: { tmdbId: 2, title: 'Kampfstern Galactica' } } },
    ));

  it('finds episodes by date, and by a number that only one season has', () =>
    expectResult({
      'The Daily Show/The.Daily.Show.2024.01.03.Guest.mkv': '9: 29x3',
      // The special of that day does not count.
      'The Daily Show/The Daily Show - 2024-03-15.mkv': '9: 29x75',
      'The Daily Show/The Daily Show - 2020-01-01.mkv': 'no_episode_number',
      'Cowboy Bebop/[Group] Cowboy Bebop - 05 [1080p].mkv': '11: 1x5',
      'Attack on Titan/Attack on Titan - 05.mkv': 'no_episode_number',
      'Attack on Titan/Attack on Titan - 20.mkv': '10: 1x20',
      'Attack on Titan/Attack on Titan S2 - 06.mkv': '10: 2x6',
      'Attack on Titan/Season 2/07.mkv': '10: 2x7',
      // Counted through from the first season: season 2 has no 30.
      'Attack on Titan/Season 2/30.mkv': 'no_episode_number',
    }));

  it('needs a handful of calls for a thousand episodes', async () => {
    await add(days('2023-01-02', 100).map((date) => `The Daily Show/${date}.mkv`));
    await add(Array.from({ length: 1_000 }, (_, i) => `Bluey/Season 1/Bluey S01E${i + 1}.mkv`));
    const summary = await run();
    expect(summary).toMatchObject({ linked: 1_100, created: 2 });
    expect(service.calls.length).toBeLessThan(10);
    service.calls.length = 0;
    await run();
    expect(service.calls).toEqual([]);
  }, 30_000);

  it('lets files wait while TMDB does not answer, and counts a folder once', async () => {
    await add([1, 2, 3, 4].map((n) => `Bluey/S01E0${n}.mkv`));
    service.goDown();
    const summary = await run();
    expect(summary).toMatchObject({ waiting: 4, unidentified: 0 });
    expect(summary.endedReason).toBeUndefined();
    expect(service.calls).toHaveLength(1);
    expect(await database.db.select().from(tvSeries)).toEqual([]);
    service.comeBack();
    await run();
    expect((await result())['Bluey/S01E04.mkv']).toBe('5: 1x4');
  });

  it('creates no series without a file for it', async () => {
    await add(['Attack on Titan/Attack on Titan - 05.mkv', 'Bluey/trailer park.mkv']);
    await run();
    expect(await database.db.select().from(tvSeries)).toEqual([]);
    const [file] = await database.db
      .select()
      .from(libraryFiles)
      .where(eq(libraryFiles.path, 'Attack on Titan/Attack on Titan - 05.mkv'));
    expect(file?.candidates).toEqual([
      { tmdbId: 10, movieId: null, seriesId: null, title: 'Attack on Titan', year: 2013 },
    ]);
  });

  it('names series after their folders without a TMDB key', () =>
    expectResult(
      {
        'Battlestar Galactica (1978)/Season 1/S01E01.mkv': 'Battlestar Galactica (1978): 1x1',
        'Battlestar Galactica (2004)/Battlestar Galactica (2004) - S01E01.mkv':
          'Battlestar Galactica (2004): 1x1',
        'Kids/Bluey S01E01.mkv': 'Bluey: 1x1',
        'Kids/Arthur S01E01.mkv': 'Arthur: 1x1',
        'Pingu/Season 1/03 - Fish.mkv': 'Pingu: 1x3',
      },
      { key: false },
    ));

  it('keeps a series that a person corrected', async () => {
    const { db } = database;
    await add(['Battlestar Galactica (1978)/S01E01.mkv']);
    await run();
    await db.update(tvSeries).set({ tmdbId: 2 });
    await add(['Battlestar Galactica (1978)/S01E02.mkv']);
    await run();
    expect(await result()).toEqual({
      'Battlestar Galactica (1978)/S01E01.mkv': '2: 1x1',
      'Battlestar Galactica (1978)/S01E02.mkv': '2: 1x2',
    });
  });

  it('gives an episode its best file, and the next one when that is gone', async () => {
    const folder = 'Bluey/Season 1/Bluey';
    const [low, high, double] = [
      `${folder} S01E01 720p HDTV.mkv`,
      `${folder} S01E01 1080p BluRay.mkv`,
      `${folder} S01E01-E02 2160p BluRay.mkv`,
    ];
    await add([low, high, double]);
    await run();
    const settled = { [low]: 'identified', [high]: '5: 1x1', [double]: '5: 1x2' };
    expect(await result()).toEqual(settled);
    await run();
    expect(await result()).toEqual(settled);

    await setGone(high, new Date());
    await run();
    expect(await result()).toEqual({ [low]: '5: 1x1', [high]: 'identified', [double]: '5: 1x2' });
    await setGone(high, null);
    await run();
    expect(await result()).toEqual(settled);
  });

  it('keeps the file that a person chose over a better one', async () => {
    const { db } = database;
    const [old, chosen] = ['Bluey/Bluey S01E01 1080p WEB.mkv', 'Bluey/Bluey S01E01 720p WEB.mkv'];
    await add([old!]);
    await run();
    // What the download import does with a release that somebody picked.
    await add([chosen!]);
    const [file] = await db
      .update(libraryFiles)
      .set({ state: 'identified', firstSeenAt: new Date(Date.now() + 60_000) })
      .where(eq(libraryFiles.path, chosen!))
      .returning();
    const [episode] = await db.select().from(tvEpisodes);
    await createTvImportStore(db).linkEpisodeFile({
      seasonId: episode!.seasonId,
      episodeNumber: '1',
      filePath: `/media/tv/${chosen!}`,
      quality: { resolution: '720p', source: 'web', gradedFrom: 'filename' },
      libraryFileId: file!.id,
      addedAt: new Date(),
    });
    await run();
    expect(await result()).toEqual({ [old!]: 'identified', [chosen!]: '5: 1x1' });
    await setGone(chosen!, new Date());
    await run();
    expect((await result())[old!]).toBe('5: 1x1');
  });

  it('lets a double episode fill in for a file that is gone', async () => {
    const [single, double] = ['Bluey/Bluey S01E01.mkv', 'Bluey/Bluey S01E01-E02.mkv'];
    await add([single!, double!]);
    await run();
    expect(await result()).toEqual({ [single!]: '5: 1x1', [double!]: '5: 1x2' });
    await setGone(single!, new Date());
    await run();
    expect((await result())[double!]).toBe('5: 1x1 1x2');
  });

  it('links no number that the only season does not have', () =>
    expectResult({
      'Bluey/Bluey - 101.mkv': 'no_episode_number',
      'Bluey/Bluey - 04.mkv': '5: 1x4',
    }));

  it('takes one relative path in two root folders for two files', async () => {
    const other = await rootFolder('/media/more');
    await add(['Bluey/S01E01.mkv']);
    await run();
    await add(['Bluey/S01E01.mkv', 'Bluey/S01E02.mkv'], other);
    await run();
    const rows = await database.db.select().from(tvEpisodes);
    expect(rows.map(({ filePath }) => filePath).sort()).toEqual([
      '/media/more/Bluey/S01E02.mkv',
      '/media/tv/Bluey/S01E01.mkv',
    ]);
  });

  it.each(['/media/tv', '/data/shows'])('links a library synced from %s', async (mount) => {
    const { db } = database;
    const [server] = await db
      .insert(schema.mediaServers)
      .values({ name: 's', type: 'jellyfin', url: 'http://s', credential: 'x' })
      .returning();
    const [library] = await db
      .insert(schema.mediaLibraries)
      .values({ mediaServerId: server!.id, externalId: '1', name: 'TV', contentType: 'tvshows', moduleId: 'tv' })
      .returning();
    const [item] = await db
      .insert(mediaItems)
      .values({ mediaLibraryId: library!.id, externalId: '1', title: 'x', contentType: 'episode' })
      .returning();
    // The server has it under a name that neither the folder nor TMDB has.
    const [series] = await db
      .insert(tvSeries)
      .values({ title: 'Heeler Family', monitored: false })
      .returning();
    const [season] = await db
      .insert(tvSeasons)
      .values({ seriesId: series!.id, seasonNumber: 1 })
      .returning();
    const addedAt = new Date('2020-01-01T00:00:00Z');
    await db.insert(tvEpisodes).values({
      seasonId: season!.id,
      episodeNumber: '1',
      monitored: false,
      mediaItemId: item!.id,
      addedAt,
      filePath: `${mount}/Bluey/Season 1/Bluey S01E01.mkv`,
    });
    await add(['Bluey/Season 1/Bluey S01E01.mkv', 'Bluey/Season 1/Bluey S01E02.mkv']);
    await run();
    expect(await result()).toEqual({
      'Bluey/Season 1/Bluey S01E01.mkv': 'Heeler Family: 1x1',
      'Bluey/Season 1/Bluey S01E02.mkv': 'Heeler Family: 1x2',
    });
    expect(await db.select().from(tvSeries)).toEqual([series]);
    const [first] = await db.select().from(tvEpisodes).where(eq(tvEpisodes.episodeNumber, '1'));
    expect(first).toMatchObject({ monitored: false, mediaItemId: item!.id, addedAt });
  });

  /** An episode as a media server reports it; without a TMDB id for the series, like Plex. */
  async function serverItem(details: Record<string, unknown>) {
    const { db } = database;
    const [server] = await db
      .insert(schema.mediaServers)
      .values({ name: 's', type: 'plex', url: 'http://s', credential: 'x' })
      .returning();
    const [library] = await db
      .insert(schema.mediaLibraries)
      .values({ mediaServerId: server!.id, externalId: '1', name: 'TV', contentType: 'tvshows', moduleId: 'tv' })
      .returning();
    const [item] = await db
      .insert(mediaItems)
      .values({ mediaLibraryId: library!.id, externalId: '1', title: 'x', contentType: 'episode', details })
      .returning();
    return item!;
  }

  it('does not take a folder of the same name in another place for this one', async () => {
    const { db } = database;
    const item = await serverItem({});
    const [series] = await db.insert(tvSeries).values({ title: 'British' }).returning();
    const [season] = await db
      .insert(tvSeasons)
      .values({ seriesId: series!.id, seasonNumber: 1 })
      .returning();
    const path = 'The Office/Season 1/The Office S01E01.mkv';
    await db.insert(tvEpisodes).values({
      seasonId: season!.id,
      episodeNumber: '1',
      mediaItemId: item.id,
      filePath: `/data/uk/${path}`,
    });
    const us = await rootFolder('/media/us');
    await add([path], us);
    await add([path]);
    await run({ nfo: { 'The Office': { tmdbId: 3 } } });
    const rows = await db.select().from(tvEpisodes).where(eq(tvEpisodes.seasonId, season!.id));
    expect(rows).toMatchObject([{ libraryFileId: null, filePath: `/data/uk/${path}` }]);
  });

  it.each(['/media/tv', '/data/shows'])(
    'finds its series again in a sync from %s, and follows a correction there',
    async (mount) => {
      const { db } = database;
      const path = 'The Office (US)/Season 1/The Office S01E05.mkv';
      await add([path]);
      await run();
      const details = {
        filePath: `${mount}/${path}`,
        seriesTitle: 'The Office (US)',
        seasonNumber: 1,
        episodeNumber: 5,
      };
      const item = await serverItem(details);
      const imports = createTvImportStore(db);
      for (let sync = 0; sync < 2; sync += 1) {
        expect(await runTvImport(imports)).toMatchObject({ seriesCreated: 0, episodesWritten: 1 });
      }
      expect(await db.select().from(tvSeries)).toHaveLength(1);
      expect(await result()).toEqual({ [path]: '3: 1x5' });

      await db.update(mediaItems).set({ details: { ...details, episodeNumber: 6 } });
      await runTvImport(imports);
      await run();
      expect(await result()).toEqual({ [path]: '3: 1x6' });
      const [wrong] = await db.select().from(tvEpisodes).where(eq(tvEpisodes.episodeNumber, '5'));
      expect(wrong).toMatchObject({ mediaItemId: null, filePath: null, libraryFileId: null });
      const [right] = await db.select().from(tvEpisodes).where(eq(tvEpisodes.episodeNumber, '6'));
      expect(right).toMatchObject({ mediaItemId: item.id, filePath: `/media/tv/${path}` });
    },
  );

  it('gives a tracked series without an id the one that it finds', async () => {
    await database.db.insert(tvSeries).values({ title: 'The Office (US)' });
    await add(['The Office (US)/S01E01.mkv', 'The Office {tmdb-3}/S01E02.mkv']);
    await run();
    expect(await result()).toEqual({
      'The Office (US)/S01E01.mkv': 'The Office (US): 1x1',
      'The Office {tmdb-3}/S01E02.mkv': '3: 1x2',
    });
  });

  it('leaves an ignored file alone', async () => {
    await add(['Bluey/S01E01.mkv']);
    await database.db.update(libraryFiles).set({ state: 'ignored' });
    await run();
    expect(await result()).toEqual({ 'Bluey/S01E01.mkv': 'ignored' });
  });
});
