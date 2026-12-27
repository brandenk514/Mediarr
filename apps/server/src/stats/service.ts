import type { Redis } from 'ioredis';
import {
  BOOK_FILE_QUALITY,
  MOVIE_FILE_QUALITY,
  MUSIC_FILE_QUALITY,
  STATS_OVERVIEW_RESPONSE_DTO,
  STATS_QUALITY_UNGRADED,
  TV_EPISODE_QUALITY,
  type StatsBooksModuleDto,
  type StatsCountUnit,
  type StatsHistoryResponseDto,
  type StatsImportsDto,
  type StatsModuleStatsDto,
  type StatsMoviesModuleDto,
  type StatsMusicModuleDto,
  type StatsOverviewResponseDto,
  type StatsPipelineDto,
  type StatsQualityCountDto,
  type StatsTvModuleDto,
} from '@mediarr/shared';
import type { ModuleRegistry } from '../modules/registry.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import {
  STATS_MODULE_IDS,
  type StatsGrabRow,
  type StatsImportRow,
  type StatsModuleDetail,
  type StatsModuleId,
  type StatsModuleRows,
  type StatsQualityRow,
  type StatsStore,
} from './store.js';

/**
 * The statistics engine (M18, issue #261): assembles the overview response
 * from the store's raw aggregations — the percent formula and the chart
 * shaping of #510 — and caches it briefly in Redis, because counts are cheap
 * at personal-library scale and the cache exists to smooth repeated page
 * loads, not to replace the queries.
 *
 * Hidden modules drop out of the overview and its totals here, the one
 * documented server-side exception to presentational hiding (#510, #166);
 * /stats/:module (#262) still answers for a hidden module. The libraries
 * section is the exception inside the user-facing overview: library
 * topology is admin-only configuration, so it reaches admins only and the
 * hidden list rides in the cache key (#628 review).
 */

export const STATS_OVERVIEW_CACHE_KEY = 'stats:overview';

/** Aggregations are cheap; the cache only smooths repeated page loads. */
export const STATS_OVERVIEW_CACHE_TTL_SECONDS = 60;

/**
 * The cache key for the hidden list: sorted and JSON-encoded so the list's
 * order and shape never split or collide entries. The hidden list rides in
 * the key because the cached response drops hidden modules out — a module
 * hidden since the last fill must miss the cached response instead of
 * staying in the overview until the TTL expires (#628 review). The list is
 * global, so the key is shared between users; the caller's role is applied
 * after the cache read, not baked into the entry.
 */
export function statsOverviewCacheKey(hidden: readonly string[]): string {
  if (hidden.length === 0) {
    return STATS_OVERVIEW_CACHE_KEY;
  }
  return `${STATS_OVERVIEW_CACHE_KEY}:${JSON.stringify([...hidden].sort())}`;
}

/**
 * One module's stat set: the shared figures plus that module's own (#262).
 * The union mirrors the four STATS_*_MODULE_DTOs; a fifth module adds one
 * member with its stat set.
 */
export type StatsModuleResponseDto =
  | StatsTvModuleDto
  | StatsMoviesModuleDto
  | StatsMusicModuleDto
  | StatsBooksModuleDto;

/**
 * The stats surface's typed faults (#262). Static codes only — never
 * derived from the request's module id.
 */
export class StatsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'StatsError';
  }
}

/** The engine's own module list — a registered module outside it has no stat set yet (#262). */
function isStatsModuleId(value: string): value is StatsModuleId {
  return (STATS_MODULE_IDS as readonly string[]).includes(value);
}

/** The grab/import window the page's "Grabs and imports" card covers. */
const PIPELINE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The added-per-month chart's span: the current month plus five before it. */
const MONTHS_SHOWN = 6;

const UNIT_BY_MODULE: Record<StatsModuleId, StatsCountUnit> = {
  tv: 'episodes',
  movies: 'movies',
  music: 'albums',
  books: 'books',
};

/** TV and movies grade the same slot shape (#109/#144); one union parses both. */
const VIDEO_QUALITY = TV_EPISODE_QUALITY.or(MOVIE_FILE_QUALITY);

export interface StatsServiceDeps {
  store: StatsStore;
  redis: Redis;
  registry: ModuleRegistry;
  visibility: ModuleVisibilityStore;
  /** Injectable clock — the window bounds are otherwise real time. */
  now?: () => Date;
}

/**
 * The history endpoint's query (#263); the route validates the wire shape
 * and hands the parsed values over.
 */
export interface StatsHistoryQuery {
  /** One module id; omitted → every visible module's rows. */
  module?: string;
  /** Look-back in UTC days including today; omitted → every recorded day. */
  days?: number;
}

export interface StatsService {
  /**
   * The overview for one caller. `isAdmin` gates the libraries section:
   * library names, modules and item counts are infrastructure configuration
   * — the `/libraries` route is admin-only (#63) — so users who are not
   * admins get an empty list (#628 review).
   */
  overview(isAdmin: boolean): Promise<StatsOverviewResponseDto>;
  /**
   * One module's stat set behind /stats/:module (#262): the shared figures
   * from the same window the overview uses, plus the module's own. The
   * registry decides which ids exist — unknown ids throw the registry's
   * 404 — and hidden modules still answer: dropping hidden modules is the
   * overview's one exception, not this endpoint's (#510). Uncached for
   * now: the queries are cheap at personal-library scale, and #262
   * settled no caching for this path — add one if page loads show the need.
   */
  moduleStats(moduleId: string): Promise<StatsModuleResponseDto>;
  /**
   * Chart history from the daily rollup (#263): one row per module per
   * recorded UTC day, oldest day first — a day without a row is simply
   * absent, never a zero. The default scope is the visible modules and
   * the page sums their rows for "All"; an explicit module answers even
   * when hidden, like /stats/:module (#510). `days` bounds the look-back
   * including today; `firstDay` reports the scope's first recorded day
   * regardless of the window — since when Mediarr counts.
   */
  history(query: StatsHistoryQuery): Promise<StatsHistoryResponseDto>;
}

/** The last six UTC calendar months, oldest first — the chart's x-axis. */
function monthKeys(now: Date): string[] {
  const keys: string[] = [];
  for (let offset = MONTHS_SHOWN - 1; offset >= 0; offset -= 1) {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    keys.push(month.toISOString().slice(0, 7));
  }
  return keys;
}

/** The first instant of the oldest shown month — the added query's bound. */
function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (MONTHS_SHOWN - 1), 1));
}

/** The first UTC day of the `days`-day history look-back, today included (#263). */
function historySinceDay(now: Date, days: number): string {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(today - (days - 1) * DAY_MS).toISOString().slice(0, 10);
}

/** have ÷ (have + missing), rounded down; null when there is nothing to count (#510). */
function percent(have: number, missing: number): number | null {
  if (have + missing === 0) {
    return null;
  }
  // Multiply before dividing: 29 / 50 * 100 is 57.999… in floating point
  // and floors to 57, while 29 * 100 / 50 is exactly 58 — the division
  // first loses the integer (#628 review).
  return Math.floor((have * 100) / (have + missing));
}

/** The display label of one graded slot; anything unparseable is ungraded (#510). */
function qualityLabel(moduleId: StatsModuleId, value: unknown): string {
  switch (moduleId) {
    case 'tv':
    case 'movies': {
      const parsed = VIDEO_QUALITY.safeParse(value);
      if (!parsed.success) {
        return STATS_QUALITY_UNGRADED;
      }
      const source = parsed.data.source;
      return `${parsed.data.resolution} ${source.charAt(0).toUpperCase()}${source.slice(1)}`;
    }
    case 'music': {
      const parsed = MUSIC_FILE_QUALITY.safeParse(value);
      if (!parsed.success) {
        return STATS_QUALITY_UNGRADED;
      }
      return parsed.data.bitrateKbps === null
        ? parsed.data.format.toUpperCase()
        : `${parsed.data.format.toUpperCase()} ${parsed.data.bitrateKbps}`;
    }
    case 'books': {
      const parsed = BOOK_FILE_QUALITY.safeParse(value);
      return parsed.success
        ? parsed.data.format.toUpperCase()
        : STATS_QUALITY_UNGRADED;
    }
  }
}

/** Raw quality slots → merged label counts, busiest first (#510's ungraded group included). */
function qualityCounts(moduleId: StatsModuleId, rows: StatsQualityRow[]): StatsQualityCountDto[] {
  const merged = new Map<string, number>();
  for (const row of rows) {
    const label = qualityLabel(moduleId, row.quality);
    merged.set(label, (merged.get(label) ?? 0) + row.count);
  }
  return [...merged.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Grab rows → the pipeline's grab figures; failed grabs leave the size figures out (#510). */
function pipelineFromGrabs(grabs: StatsGrabRow[]): Omit<StatsPipelineDto, 'imports'> {
  const countOf = (status: StatsGrabRow['status']) =>
    grabs.reduce((total, grab) => (grab.status === status ? total + grab.count : total), 0);
  const sumOf = (status: StatsGrabRow['status'], pick: (grab: StatsGrabRow) => number) =>
    grabs.reduce(
      (total, grab) => (grab.status === status ? total + pick(grab) : total),
      0,
    );
  return {
    grabbed: countOf('sent') + countOf('imported') + countOf('failed'),
    imported: countOf('imported'),
    downloading: countOf('sent'),
    failed: countOf('failed'),
    grabbedBytes: sumOf('imported', (grab) => grab.bytes) + sumOf('sent', (grab) => grab.bytes),
    grabbedUnknownSize:
      sumOf('imported', (grab) => grab.unknownSize) + sumOf('sent', (grab) => grab.unknownSize),
  };
}

/** Import rows → the pipeline's import figures. */
function importsFromRows(rows: StatsImportRow[]): StatsImportsDto {
  const countOf = (status: StatsImportRow['status']) =>
    rows.reduce((total, row) => (row.status === status ? total + row.count : total), 0);
  return {
    succeeded: countOf('imported'),
    failed: countOf('failed'),
    filesImported: rows.reduce((total, row) => total + row.filesImported, 0),
    filesSkipped: rows.reduce((total, row) => total + row.filesSkipped, 0),
  };
}

function addImports(a: StatsImportsDto, b: StatsImportsDto): StatsImportsDto {
  return {
    succeeded: a.succeeded + b.succeeded,
    failed: a.failed + b.failed,
    filesImported: a.filesImported + b.filesImported,
    filesSkipped: a.filesSkipped + b.filesSkipped,
  };
}

function addPipeline(a: Omit<StatsPipelineDto, 'imports'>, b: Omit<StatsPipelineDto, 'imports'>): Omit<StatsPipelineDto, 'imports'> {
  return {
    grabbed: a.grabbed + b.grabbed,
    imported: a.imported + b.imported,
    downloading: a.downloading + b.downloading,
    failed: a.failed + b.failed,
    grabbedBytes: a.grabbedBytes + b.grabbedBytes,
    grabbedUnknownSize: a.grabbedUnknownSize + b.grabbedUnknownSize,
  };
}

const EMPTY_PIPELINE: Omit<StatsPipelineDto, 'imports'> = {
  grabbed: 0,
  imported: 0,
  downloading: 0,
  failed: 0,
  grabbedBytes: 0,
  grabbedUnknownSize: 0,
};

const EMPTY_IMPORTS: StatsImportsDto = {
  succeeded: 0,
  failed: 0,
  filesImported: 0,
  filesSkipped: 0,
};

function assembleModule(moduleId: StatsModuleId, rows: StatsModuleRows, keys: string[]): StatsModuleStatsDto {
  const byMonth = new Map(rows.months.map((row) => [row.month, row.count]));
  return {
    moduleId,
    // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by a typed module id, never input
    unit: UNIT_BY_MODULE[moduleId],
    have: rows.counts.have,
    missing: rows.counts.missing,
    percent: percent(rows.counts.have, rows.counts.missing),
    monitored: rows.counts.monitored,
    titles: rows.counts.titles,
    unmatched: rows.counts.unmatched,
    addedPerMonth: keys.map((month) => ({ month, count: byMonth.get(month) ?? 0 })),
    decades: [...rows.decades].sort((a, b) => a.decade - b.decade),
    titlesWithoutYear: rows.counts.titlesWithoutYear,
    quality: qualityCounts(moduleId, rows.quality),
    pipeline: {
      ...pipelineFromGrabs(rows.grabs),
      imports: importsFromRows(rows.imports),
    },
  };
}

/** The shared set plus one module's own figures (#262); the switch narrows the detail union. */
function assembleModuleResponse(
  shared: StatsModuleStatsDto,
  detail: StatsModuleDetail,
): StatsModuleResponseDto {
  switch (detail.moduleId) {
    case 'tv':
      return {
        ...shared,
        series: detail.series,
        seasons: detail.seasons,
        episodes: detail.episodes,
        episodesAiringInNext7Days: detail.episodesAiringInNext7Days,
        perSeriesCompletion: detail.perSeriesCompletion,
      };
    case 'movies':
      return {
        ...shared,
        movies: detail.movies,
        collections: detail.collections,
        monitoredCollections: detail.monitoredCollections,
      };
    case 'music':
      return {
        ...shared,
        artists: detail.artists,
        albums: detail.albums,
        tracks: detail.tracks,
        playtimeMs: detail.playtimeMs,
      };
    case 'books':
      return {
        ...shared,
        authors: detail.authors,
        books: detail.books,
        editions: detail.editions,
        booksWithoutFiles: detail.booksWithoutFiles,
      };
  }
}

export function createStatsService(deps: StatsServiceDeps): StatsService {
  /** Best effort by design: a Redis outage degrades to uncached queries. */
  async function readCache(key: string): Promise<StatsOverviewResponseDto | null> {
    try {
      const raw = await deps.redis.get(key);
      if (!raw) {
        return null;
      }
      const parsed = STATS_OVERVIEW_RESPONSE_DTO.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      // A corrupt or unreadable cache entry is a miss, not an error.
      return null;
    }
  }

  async function writeCache(key: string, response: StatsOverviewResponseDto): Promise<void> {
    try {
      await deps.redis.set(
        key,
        JSON.stringify(response),
        'EX',
        STATS_OVERVIEW_CACHE_TTL_SECONDS,
      );
    } catch {
      // The cache is an optimization; failing to fill it changes nothing.
    }
  }

  return {
    async overview(isAdmin) {
      // The hidden list is read before the cache and rides in its key, so
      // a module hidden since the last fill misses the cached response
      // instead of staying in the overview until the TTL expires (#628
      // review's minor point).
      const hidden = await deps.visibility.getHidden();
      const cacheKey = statsOverviewCacheKey(hidden);
      const cached = await readCache(cacheKey);
      if (cached) {
        // The cached entry is shared between users, but library topology
        // is admin-only information (the /libraries route's posture, #63),
        // so the role is applied after the cache read (#628 review).
        return isAdmin ? cached : { ...cached, libraries: [] };
      }
      const now = deps.now ? deps.now() : new Date();
      const windowStart = new Date(now.getTime() - PIPELINE_WINDOW_MS);
      const keys = monthKeys(now);
      // Registry order, minus hidden modules (the #510 exception) and minus
      // anything the stats engine does not know yet — a fifth module adds
      // one stat set with its slice (#262, #430).
      const moduleIds = deps.registry
        .list()
        .map((mod) => mod.id)
        .filter(
          (id): id is StatsModuleId =>
            (STATS_MODULE_IDS as readonly string[]).includes(id) && !hidden.includes(id),
        );
      const monthStartAt = monthStart(now);
      const rows = await Promise.all(
        moduleIds.map((moduleId) =>
          deps.store.moduleStats(moduleId, now, windowStart, monthStartAt),
        ),
      );
      const modules = moduleIds.map((moduleId, index) =>
        // eslint-disable-next-line security/detect-object-injection -- index comes from the fixed moduleIds iteration above
        assembleModule(moduleId, rows[index] as StatsModuleRows, keys),
      );
      // Totals sum the visible modules plus the imports no module owns (#510).
      const unattributed = importsFromRows(await deps.store.unattributedImports(windowStart));
      const totalsPipeline = modules.reduce(
        (total, mod) => addPipeline(total, mod.pipeline),
        EMPTY_PIPELINE,
      );
      const totalsImports = modules.reduce(
        (total, mod) => addImports(total, mod.pipeline.imports),
        EMPTY_IMPORTS,
      );
      const libraries = (await deps.store.libraries())
        // Libraries of hidden modules drop out with the module (#510's
        // exception); a library mapped to no module stays — it hides no
        // module (#628 review).
        .filter((library) => library.moduleId === null || !hidden.includes(library.moduleId))
        .map((library) => ({
          name: library.name,
          moduleId: library.moduleId,
          lastSyncAt: library.lastSyncAt?.toISOString() ?? null,
          itemCount: library.itemCount,
        }));
      const response: StatsOverviewResponseDto = {
        modules,
        totals: { ...totalsPipeline, imports: addImports(totalsImports, unattributed) },
        libraries,
      };
      await writeCache(cacheKey, response);
      // The cache entry holds the admin view; every caller gets the role
      // applied, the miss path included.
      return isAdmin ? response : { ...response, libraries: [] };
    },

    async moduleStats(moduleId) {
      // The registry is the source of truth for which modules exist, and
      // the engine answers only for the ids it has a stat set for; both
      // gaps answer the registry's 404 (#262: "unknown module ids answer
      // consistently with the module registry's 404 semantics"). A
      // registered module without a stat set is a transient gap — the
      // module's slice adds its set — so it answers the same 404 until
      // then.
      const registered = deps.registry.list().some((mod) => mod.id === moduleId);
      if (!registered || !isStatsModuleId(moduleId)) {
        throw new StatsError(404, 'not_found');
      }
      // The same window bounds the overview computes, so a page showing
      // both answers never sees two different "last 30 days".
      const now = deps.now ? deps.now() : new Date();
      const windowStart = new Date(now.getTime() - PIPELINE_WINDOW_MS);
      const keys = monthKeys(now);
      const monthStartAt = monthStart(now);
      const [rows, detail] = await Promise.all([
        deps.store.moduleStats(moduleId, now, windowStart, monthStartAt),
        deps.store.moduleDetail(moduleId, now),
      ]);
      // No visibility read: hidden modules answer here (#510's exception
      // is the overview's alone).
      return assembleModuleResponse(assembleModule(moduleId, rows, keys), detail);
    },

    async history(query) {
      // An explicit module answers like /stats/:module does: the registry
      // decides which ids exist and the engine which have a stat set, and
      // both gaps answer the registry's 404 (#262). The hidden list is not
      // consulted — dropping hidden modules is the default scope's rule,
      // and an explicit request is the module endpoint's posture (#510).
      let moduleIds: readonly string[];
      if (query.module !== undefined) {
        const registered = deps.registry.list().some((mod) => mod.id === query.module);
        if (!registered || !isStatsModuleId(query.module)) {
          throw new StatsError(404, 'not_found');
        }
        moduleIds = [query.module];
      } else {
        const hidden = await deps.visibility.getHidden();
        moduleIds = deps.registry
          .list()
          .map((mod) => mod.id)
          .filter(
            (id): id is StatsModuleId =>
              (STATS_MODULE_IDS as readonly string[]).includes(id) && !hidden.includes(id),
          );
      }
      if (moduleIds.length === 0) {
        // Every module hidden — the same empty answer the overview gives
        // with nothing visible to chart.
        return { firstDay: null, rows: [] };
      }
      const now = deps.now ? deps.now() : new Date();
      const sinceDay = query.days !== undefined ? historySinceDay(now, query.days) : null;
      const [rows, firstDay] = await Promise.all([
        deps.store.historyRows(moduleIds, sinceDay),
        deps.store.firstRecordedDay(moduleIds),
      ]);
      return {
        firstDay,
        rows: rows.map(
          (row): StatsHistoryResponseDto['rows'][number] => ({
            moduleId: row.moduleId,
            day: row.day,
            titles: row.titles,
            total: row.totalItems,
            have: row.haveFile,
            missing: row.missing,
            monitored: row.monitored,
            playtimeMs: row.playtimeMs,
            grabbedBytes: row.grabbedBytes,
            grabbedUnknownSize: row.grabbedUnknownSize,
            titlesAdded: row.titlesAdded,
          }),
        ),
      };
    },
  };
}