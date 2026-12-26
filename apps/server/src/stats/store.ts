import { asc, sql, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { RootFolderModule } from '@mediarr/shared';

/**
 * The statistics read path (M18, issue #261): the live SQL aggregations the
 * overview endpoint answers with. Every definition follows #510 — have and
 * missing use each module's page/wanted-sweep predicate, sizes are grabbed
 * release bytes with failed grabs left out, months and days are UTC.
 * Current stats are computed live and cached briefly by the service; the
 * daily rollup (#263) stays history-only.
 *
 * The aggregates are written as SQL-template fragments over literal
 * identifiers: Postgres FILTER clauses and the correlated added-date
 * subqueries have no Drizzle-builder equivalent, and the module predicates
 * need table aliases the builder cannot express. The simple row reads
 * (libraries) stay on the builder. Date bounds ride as ISO strings: the
 * postgres-js driver rejects Date objects, and raw fragments skip the
 * column mappers that serialize them in typed queries. Same test seam as
 * every other store — a recording driver checks the SQL without a live
 * Postgres.
 */

/** The modules the stats engine knows; a fifth module adds one stat set (#262). */
export type StatsModuleId = RootFolderModule;

export const STATS_MODULE_IDS: readonly StatsModuleId[] = ['tv', 'movies', 'music', 'books'];

/** One module's state counts, in its file-state unit (episodes/movies/albums/books). */
export interface StatsModuleCounts {
  /** The missing predicate's complement inside the module's tracked population. */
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

/**
 * A `count(*) filter (where …)` aggregate over a module predicate. The TV
 * predicate bounds the air date at `now`; the marker keeps that bound a
 * query parameter instead of inlined SQL text.
 */
function filteredCount(predicate: string, now: Date): SQL<number> {
  if (!predicate.includes('$NOW')) {
    return sql<number>`count(*) filter (where ${sql.raw(predicate)})`;
  }
  const [before = '', after = ''] = predicate.split('$NOW');
  return sql<number>`count(*) filter (where ${sql.raw(before)} ${now.toISOString()} ${sql.raw(after)})`;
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
 * The have/missing predicates per module (#510): TV the TV page's rule
 * (monitored, aired, outside season 0), movies the page/sweep rule, music
 * and books the wanted-sweep rule without its search cooldown. "Have" is
 * the same population under the same rules with a file, so have + missing
 * is exactly the population and the percent can never pass 100.
 */
const MISSING_HAVE: Record<StatsModuleId, { from: string; missing: string; have: string }> = {
  tv: {
    from: 'tv_episodes e join tv_seasons s on e.season_id = s.id join tv_series sr on s.series_id = sr.id',
    missing: `e.air_date < $NOW and e.monitored and s.season_number <> 0
      and e.media_item_id is null and e.file_path is null`,
    have: `e.air_date < $NOW and e.monitored and s.season_number <> 0
      and (e.media_item_id is not null or e.file_path is not null)`,
  },
  movies: {
    from: 'movies m',
    missing: 'm.monitored and m.file_path is null and m.media_item_id is null',
    have: 'm.monitored and (m.file_path is not null or m.media_item_id is not null)',
  },
  music: {
    from: 'music_albums al join music_artists a on al.artist_id = a.id',
    missing: `a.monitored and al.monitored and al.media_item_id is null
      and (not exists (select 1 from music_tracks t where t.album_id = al.id)
        or exists (select 1 from music_tracks t where t.album_id = al.id and t.file_path is null))`,
    // An album matched to a media-server item is in the library, whether or
    // not its tracks have files here, as for movies and books.
    have: `a.monitored and al.monitored
      and (al.media_item_id is not null
        or (exists (select 1 from music_tracks t where t.album_id = al.id)
          and not exists (select 1 from music_tracks t where t.album_id = al.id and t.file_path is null)))`,
  },
  books: {
    from: 'book_books b join book_authors a on b.author_id = a.id',
    missing: `a.monitored and b.monitored
      and not exists (select 1 from book_editions ed where ed.book_id = b.id and ed.file_path is not null)
      and not exists (select 1 from book_editions ed where ed.book_id = b.id and ed.media_item_id is not null)`,
    have: `a.monitored and b.monitored
      and (exists (select 1 from book_editions ed where ed.book_id = b.id and ed.file_path is not null)
        or exists (select 1 from book_editions ed where ed.book_id = b.id and ed.media_item_id is not null))`,
  },
};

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
  music: 'release_mbid is null',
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
      const predicate = MISSING_HAVE[moduleId];
      // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
      const base = TITLES_BASE[moduleId];
      const yearColumn = releaseYearColumn(moduleId);

      const [[stateRow], [monitoredRow], [titleRow]] = await Promise.all([
        db
          .select({
            have: filteredCount(predicate.have, now),
            missing: filteredCount(predicate.missing, now),
          })
          .from(sql.raw(predicate.from)),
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
            titlesWithoutYear: sql<number>`count(*) filter (where ${sql.raw(`${yearColumn} is null`)})`,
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
          .where(sql.raw(`${yearColumn} is not null`))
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
          have: asNumber(stateRow?.have),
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