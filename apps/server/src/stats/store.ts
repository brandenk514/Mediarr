import { asc, eq, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { tvMissingEpisodes, tvTrackedEpisodes } from '@mediarr/module-tv';
import type { RootFolderModule } from '@mediarr/shared';
import { missingMovies, trackedMovies } from '../movie-wanted/store.js';
import { missingAlbums, trackedAlbums } from '../music-wanted/store.js';
import { missingBooks, trackedBooks } from '../book-wanted/store.js';

/**
 * The statistics read path (M18, issue #261): the live SQL aggregations the
 * overview endpoint answers with. Every definition follows #510 — have and
 * missing use each module's page/wanted-sweep rule, sizes are grabbed
 * release bytes with failed grabs left out, months and days are UTC.
 * Current stats are computed live and cached briefly by the service; the
 * daily rollup (#263) stays history-only.
 *
 * The have/missing state query counts with condition builders the canonical
 * stores export — the TV calendar store for TV, the wanted sweeps for movies,
 * music and books — so the statistics cannot drift from the pages and sweeps
 * the rules live in (#510: "reuse or extract the existing conditions"). The
 * remaining aggregates are SQL-template fragments over literal identifiers:
 * Postgres FILTER clauses and the correlated added-date subqueries have no
 * Drizzle-builder equivalent, and those predicates need table aliases the
 * builder cannot express. The simple row reads (libraries) stay on the
 * builder. Date bounds ride as ISO strings in the raw fragments: the
 * postgres-js driver rejects Date objects, and raw fragments skip the column
 * mappers that serialize them in typed queries — the state query's air-date
 * bound goes through a builder column, whose mapper serializes it. Same test
 * seam as every other store — a recording driver checks the SQL without a
 * live Postgres.
 */

/** The modules the stats engine knows; a fifth module adds one stat set (#262). */
export type StatsModuleId = RootFolderModule;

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

/** One media library's sync freshness for the overview. */
export interface StatsLibraryRow {
  name: string;
  moduleId: string | null;
  lastSyncAt: Date | null;
  itemCount: number;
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
  /** Import rows whose torrent maps to no module; they count only in totals (#510). */
  unattributedImports(windowStart: Date): Promise<StatsImportRow[]>;
  /** Every library's sync freshness, hidden modules included (#510). */
  libraries(): Promise<StatsLibraryRow[]>;
}

/** `count(*)` and bigint sums arrive as strings from some drivers; normalize at the boundary. */
function asNumber(value: unknown): number {
  return Number(value ?? 0);
}

/** The added-per-month chart's source column, per module (#510's added-date rule). */
function addedDateColumn(moduleId: StatsModuleId): string {
  switch (moduleId) {
    // A series is added when its earliest linked episode item was added to
    // the media server, else when Mediarr first saw the series row.
    case 'tv':
      return `coalesce((
        select min(mi.added_at)
        from tv_episodes e
        join tv_seasons s on e.season_id = s.id
        join media_items mi on e.media_item_id = mi.id
        where s.series_id = sr.id
      ), sr.created_at)`;
    // A book likewise: its earliest linked edition item, else its own row.
    case 'books':
      return `coalesce((
        select min(mi.added_at)
        from book_editions ed
        join media_items mi on ed.media_item_id = mi.id
        where ed.book_id = b.id
      ), b.created_at)`;
    // Movies and albums carry their own media-server link.
    case 'movies':
      return `coalesce((
        select mi.added_at from media_items mi where mi.id = m.media_item_id
      ), m.created_at)`;
    case 'music':
      return `coalesce((
        select mi.added_at from media_items mi where mi.id = al.media_item_id
      ), al.created_at)`;
  }
}

/** Titles-in-library ("at least one file or media-server item"), per module. */
function inLibraryPredicate(moduleId: StatsModuleId): string {
  switch (moduleId) {
    case 'tv':
      return `exists (
        select 1 from tv_seasons s2
        join tv_episodes e2 on e2.season_id = s2.id
        where s2.series_id = sr.id
          and (e2.file_path is not null or e2.media_item_id is not null)
      )`;
    case 'books':
      return `exists (
        select 1 from book_editions ed2
        where ed2.book_id = b.id
          and (ed2.file_path is not null or ed2.media_item_id is not null)
      )`;
    case 'movies':
      return `(m.file_path is not null or m.media_item_id is not null)`;
    case 'music':
      return `(al.media_item_id is not null or exists (
        select 1 from music_tracks t
        where t.album_id = al.id
          and (t.file_path is not null or t.media_item_id is not null)
      ))`;
  }
}

/** The release-year column per module; TV reads the series' first-aired date. */
function releaseYearColumn(moduleId: StatsModuleId): string {
  switch (moduleId) {
    case 'tv':
      return `extract(year from sr.first_aired_at at time zone 'UTC')`;
    case 'movies':
      return `m.year`;
    case 'music':
      return `al.year`;
    case 'books':
      return `b.year`;
  }
}

/** The file-state unit's quality-bearing table and its has-file predicate. */
function qualitySource(moduleId: StatsModuleId): { from: string; where: string } {
  switch (moduleId) {
    case 'tv':
      return {
        from: 'tv_episodes e',
        where: '(e.file_path is not null or e.media_item_id is not null)',
      };
    case 'movies':
      return {
        from: 'movies m',
        where: '(m.file_path is not null or m.media_item_id is not null)',
      };
    // Music grades on tracks: albums never carry a grade (#510).
    case 'music':
      return {
        from: 'music_tracks t',
        where: '(t.file_path is not null or t.media_item_id is not null)',
      };
    case 'books':
      return {
        from: 'book_editions ed',
        where: '(ed.file_path is not null or ed.media_item_id is not null)',
      };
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
 * The builders reference the tables by their real names, so this query
 * joins them unaliased — the only stats query that does.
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
          population: sql<number>`count(*) filter (where ${trackedMovies()})`,
          missing: sql<number>`count(*) filter (where ${missingMovies()})`,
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

/** The titles count's base table (the library unit itself). */
const TITLES_BASE: Record<StatsModuleId, { from: string; alias: string }> = {
  tv: { from: 'tv_series', alias: 'sr' },
  movies: { from: 'movies', alias: 'm' },
  music: { from: 'music_albums', alias: 'al' },
  books: { from: 'book_books', alias: 'b' },
};

export function createStatsStore(db: MediarrDb): StatsStore {
  return {
    async moduleStats(moduleId, now, windowStart, monthStart) {
      // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
      const base = TITLES_BASE[moduleId];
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
            titles: sql<number>`count(*) filter (where ${sql.raw(inLibraryPredicate(moduleId))})`,
            // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
            unmatched: sql<number>`count(*) filter (where ${sql.raw(UNMATCHED_WHERE[moduleId])})`,
            // The year-less count is the decade chart's complement: titles
            // in the library that carry no release year (#628 review —
            // wanted titles without files stay out, as they do from the
            // chart itself).
            titlesWithoutYear: sql<number>`count(*) filter (where ${sql.raw(`(${inLibraryPredicate(moduleId)}) and (${yearColumn} is null)`)})`,
          })
          .from(sql.raw(`${base.from} ${base.alias}`)),
      ]);

      // The added-date subquery, then the chart's two group-bys and the
      // pipeline's two — all independent, so they run together.
      const addedSubquery = db
        .select({ added: sql<Date>`(${sql.raw(addedDateColumn(moduleId))})`.as('added') })
        .from(sql.raw(`${base.from} ${base.alias}`))
        .where(sql.raw(inLibraryPredicate(moduleId)))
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
          .from(sql.raw(`${base.from} ${base.alias}`))
          // The chart counts titles in the library, like the growth and
          // added-per-month charts — wanted titles without a file stay out
          // (#628 review: without the condition they inflated the decades).
          .where(sql.raw(`(${inLibraryPredicate(moduleId)}) and (${yearColumn} is not null)`))
          .groupBy(sql`1`)
          .orderBy(sql`1`),
        db
          .select({ quality: sql<unknown>`quality`, count: sql<number>`count(*)` })
          .from(sql.raw(quality.from))
          .where(sql.raw(quality.where))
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
  };
}