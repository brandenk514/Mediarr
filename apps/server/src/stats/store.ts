import { and, asc, eq, exists, gte, inArray, lt, notExists, sql, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { editionHasFile, missingBooks, trackedBooks } from '@mediarr/module-books';
import { movieHasFile } from '@mediarr/module-movies';
import { albumHasFile, missingAlbums, trackHasFile, trackedAlbums } from '@mediarr/module-music';
import { tvEpisodeHasFile, tvMissingEpisodes, tvTrackedEpisodes } from '@mediarr/module-tv';
import type { RootFolderModule } from '@mediarr/shared';
import { missingMovies, trackedMovies } from '../movie-wanted/store.js';

/**
 * The statistics store (M18, issues #261/#262/#263): the live SQL
 * aggregations the overview endpoint answers with, the per-module detail
 * queries behind /stats/:module, and the daily rollup's writers and the
 * history read behind /stats/history (#263). Every definition follows #510 — have and
 * missing use each module's page/wanted-sweep rule, sizes are grabbed
 * release bytes with failed grabs left out, months and days are UTC.
 * Current stats are computed live and cached briefly by the service; the
 * daily rollup (#263) stays history-only.
 *
 * The have/missing state query counts with condition builders the canonical
 * stores export — the TV calendar store for TV, the wanted sweeps for movies,
 * music and books — so the statistics cannot drift from the pages and sweeps
 * the rules live in (#510: "reuse or extract the existing conditions"). The
 * titles, added-date and quality aggregates count with each module's has-file
 * condition builder and its added_at column (#638) — the same builders the
 * pages and sweeps use, so no spelling of "in the library" is left to drift;
 * those queries join the tables unaliased because the builders reference the
 * tables by their real names. Postgres FILTER clauses and the correlated
 * added-date subqueries stay SQL-template fragments — they have no
 * Drizzle-builder equivalent — but over the builders' conditions, not literal
 * spellings. The simple row reads (libraries) stay on the builder. Date
 * bounds ride as ISO strings in the raw fragments: the
 * postgres-js driver rejects Date objects, and raw fragments skip the column
 * mappers that serialize them in typed queries — the state query's air-date
 * bound goes through a builder column, whose mapper serializes it. Same test
 * seam as every other store — a recording driver checks the SQL without a
 * live Postgres.
 */

/**
 * The modules the stats engine knows; a fifth module adds one stat set
 * (#262). Narrowed off RootFolderModule the way grabs' GrabModule is:
 * the engine's records and switches cover these modules alone, and a
 * widening of RootFolderModule (#403's 'audiobooks') must not reach them
 * until a slice adds the module's stat set (#430).
 */
export type StatsModuleId = Extract<RootFolderModule, 'tv' | 'movies' | 'music' | 'books'>;

export const STATS_MODULE_IDS: readonly StatsModuleId[] = ['tv', 'movies', 'music', 'books'];

/** One module's state counts, in its file-state unit (episodes/movies/albums/books). */
export interface StatsModuleCounts {
  /** The tracked population minus the missing rows — #510's "have". */
  have: number;
  missing: number;
  /** Monitored rows in the module's file-state unit. */
  monitored: number;
  /** Titles with at least one file or media-server item. */
  titles: number;
  /** Rows with no provider id yet — the needs-identify state. */
  unmatched: number;
  /** Titles left out of the decade chart because they carry no release year. */
  titlesWithoutYear: number;
}

/** One bar of the added-per-month chart: a UTC calendar month and its titles. */
export interface StatsMonthRow {
  month: string;
  count: number;
}

/** One bar of the release-decade chart: a decade's first year and its titles. */
export interface StatsDecadeRow {
  decade: number;
  count: number;
}

/** One quality slot's raw jsonb value and how many rows carry it. */
export interface StatsQualityRow {
  quality: unknown;
  count: number;
}

/** Grab rows of one status inside the window: counts, bytes and unknown sizes. */
export interface StatsGrabRow {
  status: 'sent' | 'imported' | 'failed';
  count: number;
  bytes: number;
  unknownSize: number;
}

/** Import rows of one status inside the window. */
export interface StatsImportRow {
  status: 'imported' | 'failed';
  count: number;
  filesImported: number;
  filesSkipped: number;
}

/** Everything the service assembles one module's stat set from. */
export interface StatsModuleRows {
  counts: StatsModuleCounts;
  months: StatsMonthRow[];
  decades: StatsDecadeRow[];
  quality: StatsQualityRow[];
  grabs: StatsGrabRow[];
  imports: StatsImportRow[];
}

/** One series' tracked population and missing rows (#262's completion list). */
export interface StatsSeriesCompletionRow {
  seriesId: string;
  seriesTitle: string;
  /** The tracked population minus the missing rows — the shared rule. */
  have: number;
  missing: number;
}

/** TV's own figures on top of the shared set (#262). */
export interface StatsTvDetail {
  series: number;
  seasons: number;
  episodes: number;
  /** Monitored episodes with an air date in the next 7 days. */
  episodesAiringInNext7Days: number;
  /** Every series, sorted by title; a series with nothing tracked is 0/0. */
  perSeriesCompletion: StatsSeriesCompletionRow[];
}

/** Movies' own figures (#262); collections are Radarr parity. */
export interface StatsMoviesDetail {
  movies: number;
  collections: number;
  monitoredCollections: number;
}

/** Music's own figures (#262); playtime is summed track duration. */
export interface StatsMusicDetail {
  artists: number;
  albums: number;
  tracks: number;
  /** Total playtime in ms across music_tracks.duration_ms. */
  playtimeMs: number;
}

/** Books' own figures (#262); formats ride the shared quality set. */
export interface StatsBooksDetail {
  authors: number;
  books: number;
  editions: number;
  /** Books with no file-bearing edition, monitored or not. */
  booksWithoutFiles: number;
}

/** One module's own counts, tagged with its module id (#262). */
export type StatsModuleDetail =
  | ({ moduleId: 'tv' } & StatsTvDetail)
  | ({ moduleId: 'movies' } & StatsMoviesDetail)
  | ({ moduleId: 'music' } & StatsMusicDetail)
  | ({ moduleId: 'books' } & StatsBooksDetail);

/** One media library's sync freshness for the overview. */
export interface StatsLibraryRow {
  name: string;
  moduleId: string | null;
  lastSyncAt: Date | null;
  itemCount: number;
}

/**
 * One library_stats_daily row as stored (#263) — the history read's raw
 * shape, in the table's own column naming. The service maps it onto the
 * wire DTO.
 */
export interface StatsHistoryRow {
  moduleId: string;
  /** 'YYYY-MM-DD' — the UTC day the row rolls up. */
  day: string;
  titles: number;
  totalItems: number;
  haveFile: number;
  missing: number;
  monitored: number;
  playtimeMs: number;
  grabbedBytes: number;
  grabbedUnknownSize: number;
  titlesAdded: number;
}

export interface StatsStore {
  /**
   * One module's raw aggregation bundle. `now` bounds the TV missing/have
   * air-date rule, `windowStart` the 30-day grab/import window, and
   * `monthStart` the first of the six months the added-per-month chart
   * covers — all decided by the service so every module shares one window.
   */
  moduleStats(
    moduleId: StatsModuleId,
    now: Date,
    windowStart: Date,
    monthStart: Date,
  ): Promise<StatsModuleRows>;
  /**
   * One module's own counts on top of the shared set (#262). `now` bounds
   * the TV airing window and the tracked/missing rules the per-series
   * completion counts with; the other modules ignore it. Only the
   * /stats/:module endpoint calls this — the overview never pays for the
   * extra queries.
   */
  moduleDetail(moduleId: StatsModuleId, now: Date): Promise<StatsModuleDetail>;
  /** Import rows whose torrent maps to no module; they count only in totals (#510). */
  unattributedImports(windowStart: Date): Promise<StatsImportRow[]>;
  /** Every library's sync freshness, hidden modules included (#510). */
  libraries(): Promise<StatsLibraryRow[]>;
  /**
   * Records one module's library_stats_daily row for the UTC day
   * [dayStart, dayEnd) and upserts it — the unique (module, day) key is
   * what makes the snapshot job's reruns idempotent (#263). `now` bounds
   * the state counts' TV air-date rule — the state at the run, like the
   * live stats read — while the grabbed and added figures cover the day
   * window. Hidden modules record like visible ones, so un-hiding one
   * leaves no gap in its charts.
   */
  recordDailySnapshot(
    moduleId: StatsModuleId,
    now: Date,
    dayStart: Date,
    dayEnd: Date,
  ): Promise<void>;
  /**
   * Completes a day's grabbed figures: recomputes the module's grabbed
   * bytes and unknown-size count over the closed window [dayStart,
   * dayEnd) and writes just those two columns — the row's other columns
   * stay as the snapshot recorded them (#263). A day the job never ran
   * has no row, and none is invented: history drops missing days rather
   * than sending zeros.
   */
  completeDailyGrabs(moduleId: StatsModuleId, dayStart: Date, dayEnd: Date): Promise<void>;
  /**
   * The stored rollup rows of the module scope, oldest day first (#263).
   * `sinceDay` ('YYYY-MM-DD', inclusive) bounds the look-back; null reads
   * every recorded day. The caller owns the scope — the service applies
   * the visibility rules — and passes a non-empty list.
   */
  historyRows(moduleIds: readonly string[], sinceDay: string | null): Promise<StatsHistoryRow[]>;
  /**
   * The scope's first recorded day, 'YYYY-MM-DD'; null until a snapshot
   * has recorded one (#263). A look-back window never moves it — it
   * answers "since when does Mediarr count", not "what did the window
   * hold".
   */
  firstRecordedDay(moduleIds: readonly string[]): Promise<string | null>;
  /**
   * One module's latest recorded day, 'YYYY-MM-DD', strictly before
   * `beforeDay`; null until a snapshot has recorded one that early
   * (#263). The snapshot job completes that day's grabbed figures: the
   * previous day in normal operation, and after a longer stop the last
   * day the job recorded — so that row's window closes either way
   * instead of staying at its own run's figures.
   */
  latestRecordedDay(moduleId: StatsModuleId, beforeDay: string): Promise<string | null>;
}

/** `count(*)` and bigint sums arrive as strings from some drivers; normalize at the boundary. */
function asNumber(value: unknown): number {
  return Number(value ?? 0);
}

/** The "airing soon" window (#262): episodes airing within the next 7 days. */
const AIRING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** A whole-table row count — the detail queries' simple figures (#262). */
async function countTable(db: MediarrDb, table: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)` })
    .from(sql.raw(table));
  return asNumber(row?.total);
}

/** A row count behind a raw where fragment — the monitored collections (#262). */
async function countWhere(db: MediarrDb, table: string, where: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)` })
    .from(sql.raw(table))
    .where(sql.raw(where));
  return asNumber(row?.total);
}

/**
 * The monitored episodes airing in the next 7 days (#262): air date from
 * now up to — not including — the window's end. Specials stay in: the
 * calendar shows them, and the season-0 exclusion is the missing rule's,
 * not a calendar's (#510, #297). The bounds ride through the builder
 * columns' mappers like the state query's.
 */
async function countAiringSoon(db: MediarrDb, now: Date): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)` })
    .from(schema.tvEpisodes)
    .where(
      and(
        eq(schema.tvEpisodes.monitored, true),
        gte(schema.tvEpisodes.airDate, now),
        lt(schema.tvEpisodes.airDate, new Date(now.getTime() + AIRING_WINDOW_MS)),
      ),
    );
  return asNumber(row?.total);
}

/** The total playtime across every music track (#262); the sum rides as text like the grab bytes — bigint sums arrive as strings from some drivers. */
async function sumPlaytimeMs(db: MediarrDb): Promise<number> {
  const [row] = await db
    .select({ ms: sql<string>`coalesce(sum(duration_ms), 0)::text` })
    .from(sql.raw('music_tracks'));
  return asNumber(row?.ms);
}

/**
 * Books with no file-bearing edition, monitored or not (#262): the
 * has-file rule (#638) inverted at the book level — the same edition-level
 * EXISTS the wanted sweep answers with, monitoring left out. Unlike the
 * shared missing count, monitoring plays no part.
 */
async function countBooksWithoutFiles(db: MediarrDb): Promise<number> {
  const books = schema.bookBooks;
  const editions = schema.bookEditions;
  const [row] = await db
    .select({ total: sql<number>`count(*)` })
    .from(books)
    .where(
      notExists(
        db
          .select({ editionId: editions.id })
          .from(editions)
          .where(and(eq(editions.bookId, books.id), editionHasFile())),
      ),
    );
  return asNumber(row?.total);
}

/** The 'YYYY-MM-DD' key of the UTC day a snapshot window starts on (#263). */
function dayKey(dayStart: Date): string {
  return dayStart.toISOString().slice(0, 10);
}

/**
 * One module's grabbed figures over a UTC day window (#263): failed grabs
 * out entirely, null sizes out of the bytes but counted as unknown-size
 * grabs — the same exclusion the live pipeline's size figures run (#510).
 * The bounds ride as ISO strings: the postgres-js driver rejects Date
 * objects in raw fragments.
 */
async function grabbedFigures(
  db: MediarrDb,
  moduleId: StatsModuleId,
  dayStartIso: string,
  dayEndIso: string,
): Promise<{ bytes: number; unknownSize: number }> {
  const [row] = await db
    .select({
      bytes: sql<string>`coalesce(sum(size), 0)::text`,
      unknownSize: sql<number>`count(*) filter (where size is null)`,
    })
    .from(sql`download_grabs`)
    .where(
      sql`module_id = ${moduleId} and created_at >= ${dayStartIso} and created_at < ${dayEndIso} and status <> 'failed'`,
    );
  return { bytes: asNumber(row?.bytes), unknownSize: asNumber(row?.unknownSize) };
}

/**
 * The added-per-month chart's source column, per module. #638 copies the
 * media item's add date onto the module's own rows at link time, so the
 * rule reads the copied column — the earliest episode's or edition's date
 * for the hierarchical modules, the row's own for movies and albums — and
 * falls back to the row's created_at exactly as before (#510). The
 * subqueries correlate over the real table names, unaliased like every
 * stats query since #638.
 */
function addedDateColumn(moduleId: StatsModuleId): SQL {
  switch (moduleId) {
    // A series is added when its earliest episode's copied date is set,
    // else when Mediarr first saw the series row.
    case 'tv':
      return sql`coalesce((
        select min(${schema.tvEpisodes.addedAt})
        from ${schema.tvEpisodes}
        inner join ${schema.tvSeasons} on ${eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id)}
        where ${eq(schema.tvSeasons.seriesId, schema.tvSeries.id)}
      ), ${schema.tvSeries.createdAt})`;
    // A book likewise: its earliest edition's copied date, else its own row.
    case 'books':
      return sql`coalesce((
        select min(${schema.bookEditions.addedAt})
        from ${schema.bookEditions}
        where ${eq(schema.bookEditions.bookId, schema.bookBooks.id)}
      ), ${schema.bookBooks.createdAt})`;
    // Movies and albums carry their own copied date.
    case 'movies':
      return sql`coalesce(${schema.movies.addedAt}, ${schema.movies.createdAt})`;
    case 'music':
      return sql`coalesce(${schema.musicAlbums.addedAt}, ${schema.musicAlbums.createdAt})`;
  }
}

/**
 * Titles-in-library ("at least one file or media-server item"), per
 * module: the has-file rule (#638) at each module's library level, spelled
 * by the module's own condition builder — the episode/edition/track-level
 * EXISTS the wanted sweeps answer with — so the statistics count with the
 * pages' rule and no spelling is left to drift. The db builds the
 * subqueries; the movies and album forms need none.
 */
function inLibraryCondition(moduleId: StatsModuleId, db: MediarrDb): SQL {
  switch (moduleId) {
    case 'tv':
      return exists(
        db
          .select({ episodeId: schema.tvEpisodes.id })
          .from(schema.tvEpisodes)
          .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
          .where(
            and(eq(schema.tvSeasons.seriesId, schema.tvSeries.id), tvEpisodeHasFile()),
          ),
      );
    case 'books':
      return exists(
        db
          .select({ editionId: schema.bookEditions.id })
          .from(schema.bookEditions)
          .where(and(eq(schema.bookEditions.bookId, schema.bookBooks.id), editionHasFile())),
      );
    case 'movies':
      return movieHasFile();
    case 'music':
      return albumHasFile(db);
  }
}

/** The release-year column per module; TV reads the series' first-aired date. */
function releaseYearColumn(moduleId: StatsModuleId): string {
  switch (moduleId) {
    case 'tv':
      return `extract(year from tv_series.first_aired_at at time zone 'UTC')`;
    case 'movies':
      return 'movies.year';
    case 'music':
      return 'music_albums.year';
    case 'books':
      return 'book_books.year';
  }
}

/**
 * The file-state unit's quality-bearing table and its has-file predicate
 * (#638): the quality chart counts the file-bearing rows of each unit with
 * the module's own condition builder.
 */
function qualitySource(moduleId: StatsModuleId): { from: string; where: SQL } {
  switch (moduleId) {
    case 'tv':
      return { from: 'tv_episodes', where: tvEpisodeHasFile() };
    case 'movies':
      return { from: 'movies', where: movieHasFile() };
    // Music grades on tracks: albums never carry a grade (#510).
    case 'music':
      return { from: 'music_tracks', where: trackHasFile() };
    case 'books':
      return { from: 'book_editions', where: editionHasFile() };
  }
}

/**
 * The have/missing state query per module (#510): the module's tracked
 * population and the missing rule, both condition builders exported by the
 * store that owns the rule — the TV calendar store for TV, the wanted
 * sweeps for movies, music and books — so the statistics cannot drift from
 * the pages and sweeps the rules live in (#510: "reuse or extract the
 * existing conditions"; #519 adjusts the movie rule there and this query
 * follows). "Have" is the population minus the missing rows, which keeps
 * have + missing exactly the population and the percent at or below 100.
 * The builders reference the tables by their real names, so this query —
 * like every stats query since #638 — joins them unaliased.
 */
function moduleStateQuery(moduleId: StatsModuleId, db: MediarrDb, now: Date) {
  switch (moduleId) {
    case 'tv':
      return db
        .select({
          population: sql<number>`count(*) filter (where ${tvTrackedEpisodes(now)})`,
          missing: sql<number>`count(*) filter (where ${tvMissingEpisodes(now)})`,
        })
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id));
    case 'movies':
      return db
        .select({
          population: sql<number>`count(*) filter (where ${trackedMovies(now)})`,
          missing: sql<number>`count(*) filter (where ${missingMovies(now)})`,
        })
        .from(schema.movies);
    case 'music':
      return db
        .select({
          population: sql<number>`count(*) filter (where ${trackedAlbums()})`,
          missing: sql<number>`count(*) filter (where ${missingAlbums(db)})`,
        })
        .from(schema.musicAlbums)
        .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id));
    case 'books':
      return db
        .select({
          population: sql<number>`count(*) filter (where ${trackedBooks()})`,
          missing: sql<number>`count(*) filter (where ${missingBooks(db)})`,
        })
        .from(schema.bookBooks)
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id));
  }
}

/** The monitored count: rows in the file-state unit carrying the flag. */
const MONITORED_FROM: Record<StatsModuleId, { from: string; where: string }> = {
  tv: { from: 'tv_episodes', where: 'monitored' },
  movies: { from: 'movies', where: 'monitored' },
  music: { from: 'music_albums', where: 'monitored' },
  books: { from: 'book_books', where: 'monitored' },
};

/** The unmatched count: the module's provider key is null until matched. */
const UNMATCHED_WHERE: Record<StatsModuleId, string> = {
  tv: 'tmdb_id is null',
  movies: 'tmdb_id is null',
  // Albums carry two MusicBrainz keys: no code writes the release MBID yet,
  // and the import and add flows write the release-group MBID, so an album
  // is unmatched only when it has neither — the release MBID alone reported
  // every album as unmatched (#628 review).
  music: 'release_mbid is null and release_group_id is null',
  books: 'work_key is null',
};

/**
 * The titles count's base table (the library unit itself). Unaliased, so
 * the #638 condition builders — which reference the tables by their real
 * names — apply to the titles, added-date and decade queries too.
 */
const TITLES_BASE: Record<StatsModuleId, string> = {
  tv: 'tv_series',
  movies: 'movies',
  music: 'music_albums',
  books: 'book_books',
};

export function createStatsStore(db: MediarrDb): StatsStore {
  return {
    async moduleStats(moduleId, now, windowStart, monthStart) {
      // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
      const titlesBase = TITLES_BASE[moduleId];
      const yearColumn = releaseYearColumn(moduleId);

      const [[stateRow], [monitoredRow], [titleRow]] = await Promise.all([
        moduleStateQuery(moduleId, db, now),
        db
          .select({ monitored: sql<number>`count(*)` })
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
          .from(sql.raw(MONITORED_FROM[moduleId].from))
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
          .where(sql.raw(MONITORED_FROM[moduleId].where)),
        db
          .select({
            titles: sql<number>`count(*) filter (where ${inLibraryCondition(moduleId, db)})`,
            // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
            unmatched: sql<number>`count(*) filter (where ${sql.raw(UNMATCHED_WHERE[moduleId])})`,
            // The year-less count is the decade chart's complement: titles
            // in the library that carry no release year (#628 review —
            // wanted titles without files stay out, as they do from the
            // chart itself).
            titlesWithoutYear: sql<number>`count(*) filter (where (${inLibraryCondition(moduleId, db)}) and (${sql.raw(yearColumn)} is null))`,
          })
          .from(sql.raw(titlesBase)),
      ]);

      // The added-date subquery, then the chart's two group-bys and the
      // pipeline's two — all independent, so they run together.
      const addedSubquery = db
        .select({ added: sql<Date>`(${addedDateColumn(moduleId)})`.as('added') })
        .from(sql.raw(titlesBase))
        .where(inLibraryCondition(moduleId, db))
        .as('t');
      const quality = qualitySource(moduleId);

      const [monthRows, decadeRows, qualityRows, grabRows, importRows] = await Promise.all([
        db
          .select({
            month: sql<string>`to_char(${addedSubquery.added} at time zone 'UTC', 'YYYY-MM')`,
            count: sql<number>`count(*)`,
          })
          .from(addedSubquery)
          .where(sql`${addedSubquery.added} >= ${monthStart.toISOString()}`)
          .groupBy(sql`1`)
          .orderBy(sql`1`),
        db
          .select({
            decade: sql<number>`cast(floor(${sql.raw(`${yearColumn} / 10`)}) as integer) * 10`,
            count: sql<number>`count(*)`,
          })
          .from(sql.raw(titlesBase))
          // The chart counts titles in the library, like the growth and
          // added-per-month charts — wanted titles without a file stay out
          // (#628 review: without the condition they inflated the decades).
          .where(
            sql`(${inLibraryCondition(moduleId, db)}) and (${sql.raw(yearColumn)} is not null)`,
          )
          .groupBy(sql`1`)
          .orderBy(sql`1`),
        db
          .select({ quality: sql<unknown>`quality`, count: sql<number>`count(*)` })
          .from(sql.raw(quality.from))
          .where(quality.where)
          .groupBy(sql`quality`),
        db
          .select({
            status: sql<string>`status`,
            count: sql<number>`count(*)`,
            bytes: sql<string>`coalesce(sum(size), 0)::text`,
            unknownSize: sql<number>`count(*) filter (where size is null)`,
          })
          .from(sql`download_grabs`)
          .where(sql`module_id = ${moduleId} and created_at >= ${windowStart.toISOString()}`)
          .groupBy(sql`status`),
        db
          .select({
            status: sql<string>`status`,
            count: sql<number>`count(*)`,
            filesImported: sql<number>`coalesce(sum(files_imported), 0)`,
            filesSkipped: sql<number>`coalesce(sum(files_skipped), 0)`,
          })
          .from(sql`download_imports`)
          .where(sql`module_id = ${moduleId} and created_at >= ${windowStart.toISOString()}`)
          .groupBy(sql`status`),
      ]);

      return {
        counts: {
          // Have is the tracked population minus the missing rows (#510):
          // the state query answered both in one query, so the two can
          // never disagree and have + missing is exactly the population.
          have: asNumber(stateRow?.population) - asNumber(stateRow?.missing),
          missing: asNumber(stateRow?.missing),
          monitored: asNumber(monitoredRow?.monitored),
          titles: asNumber(titleRow?.titles),
          unmatched: asNumber(titleRow?.unmatched),
          titlesWithoutYear: asNumber(titleRow?.titlesWithoutYear),
        },
        months: monthRows.map((row) => ({ month: row.month, count: asNumber(row.count) })),
        decades: decadeRows.map((row) => ({
          decade: asNumber(row.decade),
          count: asNumber(row.count),
        })),
        quality: qualityRows.map((row) => ({ quality: row.quality, count: asNumber(row.count) })),
        grabs: grabRows.map((row) => ({
          status: row.status as StatsGrabRow['status'],
          count: asNumber(row.count),
          bytes: asNumber(row.bytes),
          unknownSize: asNumber(row.unknownSize),
        })),
        imports: importRows.map((row) => ({
          status: row.status as StatsImportRow['status'],
          count: asNumber(row.count),
          filesImported: asNumber(row.filesImported),
          filesSkipped: asNumber(row.filesSkipped),
        })),
      };
    },

    async moduleDetail(moduleId, now) {
      switch (moduleId) {
        case 'tv': {
          const [series, seasons, episodes, episodesAiringInNext7Days, completionRows] =
            await Promise.all([
              countTable(db, 'tv_series'),
              countTable(db, 'tv_seasons'),
              countTable(db, 'tv_episodes'),
              countAiringSoon(db, now),
              // One row per series, sorted by title: the tracked population
              // and the missing rows with the calendar store's exported
              // builders — the same rules the state query counts with, so
              // the completion list cannot drift from the page's numbers
              // (#510). The left joins keep series with nothing tracked at
              // 0/0, and have is the population minus the missing rows —
              // the same subtraction the shared counts run.
              db
                .select({
                  seriesId: schema.tvSeries.id,
                  seriesTitle: schema.tvSeries.title,
                  population: sql<number>`count(*) filter (where ${tvTrackedEpisodes(now)})`,
                  missing: sql<number>`count(*) filter (where ${tvMissingEpisodes(now)})`,
                })
                .from(schema.tvSeries)
                .leftJoin(schema.tvSeasons, eq(schema.tvSeasons.seriesId, schema.tvSeries.id))
                .leftJoin(schema.tvEpisodes, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
                .groupBy(schema.tvSeries.id, schema.tvSeries.title)
                .orderBy(asc(schema.tvSeries.title), asc(schema.tvSeries.id)),
            ]);
          return {
            moduleId: 'tv',
            series,
            seasons,
            episodes,
            episodesAiringInNext7Days,
            perSeriesCompletion: completionRows.map((row) => ({
              seriesId: row.seriesId,
              seriesTitle: row.seriesTitle,
              have: asNumber(row.population) - asNumber(row.missing),
              missing: asNumber(row.missing),
            })),
          };
        }
        case 'movies': {
          const [movies, collections, monitoredCollections] = await Promise.all([
            countTable(db, 'movies'),
            countTable(db, 'movie_collections'),
            countWhere(db, 'movie_collections', 'monitored'),
          ]);
          return { moduleId: 'movies', movies, collections, monitoredCollections };
        }
        case 'music': {
          const [artists, albums, tracks, playtimeMs] = await Promise.all([
            countTable(db, 'music_artists'),
            countTable(db, 'music_albums'),
            countTable(db, 'music_tracks'),
            sumPlaytimeMs(db),
          ]);
          return { moduleId: 'music', artists, albums, tracks, playtimeMs };
        }
        case 'books': {
          const [authors, books, editions, booksWithoutFiles] = await Promise.all([
            countTable(db, 'book_authors'),
            countTable(db, 'book_books'),
            countTable(db, 'book_editions'),
            countBooksWithoutFiles(db),
          ]);
          return { moduleId: 'books', authors, books, editions, booksWithoutFiles };
        }
      }
    },

    async unattributedImports(windowStart) {
      const rows = await db
        .select({
          status: sql<string>`status`,
          count: sql<number>`count(*)`,
          filesImported: sql<number>`coalesce(sum(files_imported), 0)`,
          filesSkipped: sql<number>`coalesce(sum(files_skipped), 0)`,
        })
        .from(sql`download_imports`)
        .where(sql`module_id is null and created_at >= ${windowStart.toISOString()}`)
        .groupBy(sql`status`);
      return rows.map((row) => ({
        status: row.status as StatsImportRow['status'],
        count: asNumber(row.count),
        filesImported: asNumber(row.filesImported),
        filesSkipped: asNumber(row.filesSkipped),
      }));
    },

    async libraries() {
      const rows = await db
        .select({
          name: schema.mediaLibraries.name,
          moduleId: schema.mediaLibraries.moduleId,
          lastSyncAt: schema.mediaLibraries.lastSyncAt,
          itemCount: schema.mediaLibraries.itemCount,
        })
        .from(schema.mediaLibraries)
        .orderBy(asc(schema.mediaLibraries.name));
      return rows;
    },

    async recordDailySnapshot(moduleId, now, dayStart, dayEnd) {
      // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
      const titlesBase = TITLES_BASE[moduleId];
      const dayStartIso = dayStart.toISOString();
      const dayEndIso = dayEnd.toISOString();

      // The state bundle first — the same queries and rules the live stats
      // run with, so a rollup row and the endpoint can never disagree —
      // then the day-windowed figures, then the upsert. The fixed order is
      // the recording-driver seam's contract.
      const [[stateRow], [monitoredRow], [titleRow]] = await Promise.all([
        moduleStateQuery(moduleId, db, now),
        db
          .select({ monitored: sql<number>`count(*)` })
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
          .from(sql.raw(MONITORED_FROM[moduleId].from))
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
          .where(sql.raw(MONITORED_FROM[moduleId].where)),
        db
          .select({
            titles: sql<number>`count(*) filter (where ${inLibraryCondition(moduleId, db)})`,
          })
          .from(sql.raw(titlesBase)),
      ]);
      // Only music carries playtime; the other modules record 0 (#260).
      // Awaited here rather than inside the Promise.all above: an async
      // helper in that array issues its query ahead of the lazy builders,
      // and the fixed issue order is the recording-driver seam's contract.
      const playtimeMs = moduleId === 'music' ? await sumPlaytimeMs(db) : 0;

      // The added-date subquery windowed to the day — the same added-date
      // rule the added-per-month chart counts with (#510, reading the item
      // date #638 copies onto the rows), but as of the run: #263 completes
      // only the grabbed figures, so a title added after the day's run
      // lands in no daily row and the rows can sum to less than the
      // month's chart.
      const addedSubquery = db
        .select({ added: sql<Date>`(${addedDateColumn(moduleId)})`.as('added') })
        .from(sql.raw(titlesBase))
        .where(inLibraryCondition(moduleId, db))
        .as('t');
      const [grabbed, addedRows] = await Promise.all([
        grabbedFigures(db, moduleId, dayStartIso, dayEndIso),
        db
          .select({ count: sql<number>`count(*)` })
          .from(addedSubquery)
          .where(
            sql`${addedSubquery.added} >= ${dayStartIso} and ${addedSubquery.added} < ${dayEndIso}`,
          ),
      ]);

      const population = asNumber(stateRow?.population);
      const missing = asNumber(stateRow?.missing);
      await db
        .insert(schema.libraryStatsDaily)
        .values({
          module: moduleId,
          day: dayKey(dayStart),
          titles: asNumber(titleRow?.titles),
          // The tracked population; have is the population minus the
          // missing rows — the same subtraction the live counts run
          // (#510), so have + missing is exactly the population.
          totalItems: population,
          haveFile: population - missing,
          missing,
          monitored: asNumber(monitoredRow?.monitored),
          playtimeMs,
          grabbedBytes: grabbed.bytes,
          grabbedUnknownSize: grabbed.unknownSize,
          titlesAdded: asNumber(addedRows[0]?.count),
        })
        .onConflictDoUpdate({
          target: [schema.libraryStatsDaily.module, schema.libraryStatsDaily.day],
          set: {
            titles: sql`excluded.titles`,
            totalItems: sql`excluded.total_items`,
            haveFile: sql`excluded.have_file`,
            missing: sql`excluded.missing`,
            monitored: sql`excluded.monitored`,
            playtimeMs: sql`excluded.playtime_ms`,
            grabbedBytes: sql`excluded.grabbed_bytes`,
            grabbedUnknownSize: sql`excluded.grabbed_unknown_size`,
            titlesAdded: sql`excluded.titles_added`,
          },
        });
    },

    async completeDailyGrabs(moduleId, dayStart, dayEnd) {
      const grabbed = await grabbedFigures(
        db,
        moduleId,
        dayStart.toISOString(),
        dayEnd.toISOString(),
      );
      await db
        .update(schema.libraryStatsDaily)
        .set({ grabbedBytes: grabbed.bytes, grabbedUnknownSize: grabbed.unknownSize })
        .where(
          and(
            eq(schema.libraryStatsDaily.module, moduleId),
            eq(schema.libraryStatsDaily.day, dayKey(dayStart)),
          ),
        );
    },

    async historyRows(moduleIds, sinceDay) {
      const conditions = [inArray(schema.libraryStatsDaily.module, [...moduleIds])];
      if (sinceDay !== null) {
        conditions.push(gte(schema.libraryStatsDaily.day, sinceDay));
      }
      return db
        .select({
          moduleId: schema.libraryStatsDaily.module,
          day: schema.libraryStatsDaily.day,
          titles: schema.libraryStatsDaily.titles,
          totalItems: schema.libraryStatsDaily.totalItems,
          haveFile: schema.libraryStatsDaily.haveFile,
          missing: schema.libraryStatsDaily.missing,
          monitored: schema.libraryStatsDaily.monitored,
          playtimeMs: schema.libraryStatsDaily.playtimeMs,
          grabbedBytes: schema.libraryStatsDaily.grabbedBytes,
          grabbedUnknownSize: schema.libraryStatsDaily.grabbedUnknownSize,
          titlesAdded: schema.libraryStatsDaily.titlesAdded,
        })
        .from(schema.libraryStatsDaily)
        .where(and(...conditions))
        // Oldest day first; the module id breaks ties so one day's rows
        // arrive in a stable order across requests (#263).
        .orderBy(asc(schema.libraryStatsDaily.day), asc(schema.libraryStatsDaily.module));
    },

    async firstRecordedDay(moduleIds) {
      const [row] = await db
        .select({ day: sql<string | null>`min(day)` })
        .from(schema.libraryStatsDaily)
        .where(inArray(schema.libraryStatsDaily.module, [...moduleIds]));
      return row?.day ?? null;
    },

    async latestRecordedDay(moduleId, beforeDay) {
      // The bound rides as a 'YYYY-MM-DD' string, which Postgres compares
      // against the date column; max() answers the same key's format.
      const [row] = await db
        .select({ day: sql<string | null>`max(day)` })
        .from(schema.libraryStatsDaily)
        .where(
          and(
            eq(schema.libraryStatsDaily.module, moduleId),
            lt(schema.libraryStatsDaily.day, beforeDay),
          ),
        );
      return row?.day ?? null;
    },
  };
}