import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { artworkVersion, containsText, onPage, schema, type MediarrDb } from '@mediarr/db';
import type {
  ListQuery,
  TvEpisodeQuality,
  TvEpisodeState,
  TvSeasonSummaryDto,
  TvSeriesDetailDto,
  TvSeriesDetailEpisodeDto,
  TvSeriesDetailSeasonDto,
  TvSeriesListItemDto,
  TvSeriesSeasonDto,
  TvSeriesStatsDto,
  TvSeriesSummaryDto,
} from '@mediarr/shared';
import { artworkUrl, backdropUrlsFor } from '@mediarr/shared';
import { parseEpisodeQuality, tvMissingEpisodes } from '../calendar/store.js';
import { hasFile, libraryFileGone, libraryFilePlays } from '../library/has-file.js';
import { qualityRank } from '../quality/grade.js';

/**
 * Query surface the series-library grid/detail routes (issue #123) need, so
 * route logic is testable without a live Postgres — same pattern as
 * TvCalendarStore in calendar/store.ts.
 */

/**
 * One tracked series, joined with its quality-profile name (#109). Named
 * "library" to stay distinct from the import engine's TvSeriesRow.
 */
export interface TvSeriesLibraryRow {
  id: string;
  title: string;
  tmdbId: number | null;
  monitored: boolean;
  qualityProfileId: string | null;
  /** Null when the series falls back to the default profile. */
  qualityProfileName: string | null;
  overview: string | null;
  posterUrl: string | null;
  /** Bare TMDB backdrop path (#586); null until the refresh fills it. */
  backdropPath: string | null;
  /**
   * The media-server item the backdrop fallback resolves to (#586 review):
   * a series row carries no item link of its own, but its episodes do —
   * one episode whose item has a backdrop stands in for the series. Null
   * when the series has a stored TMDB backdrop or no episode's item
   * carries one.
   */
  mediaItemId: string | null;
  /** That item's synced backdrop key; gates the proxy URLs like movies'. */
  mediaItemBackdropKey: string | null;
  /** The pictures from the series' folder (#644), for what TMDB has none of. */
  coverVersion: string | null;
  backdropVersion: string | null;
  status: string | null;
  network: string | null;
  firstAiredAt: Date | null;
  path: string | null;
}

/** Per-episode facts the stats aggregation needs (one flat query). */
export interface TvSeriesEpisodeStatRow {
  seriesId: string;
  airDate: Date | null;
  mediaItemId: string | null;
  filePath: string | null;
  /**
   * Whether the episode's library-file link points at a file the scanner
   * has marked gone (#639 review); the JS form of the rule reads it.
   */
  libraryFileGone: boolean;
  /** Raw jsonb quality slot; feeds pickBestQuality (#124). */
  quality: unknown;
  /** Counted by the missing list (tvMissingEpisodes). */
  missing: boolean;
}

/** A library row with its computed stats and representative quality. */
export interface TvSeriesLibraryEntry extends TvSeriesLibraryRow {
  stats: TvSeriesStatsDto;
  bestQuality: TvEpisodeQuality | null;
}

/** One episode in the detail tree, joined with its season number. */
export interface TvSeriesDetailEpisodeRow {
  episodeId: string;
  seasonNumber: number;
  episodeNumber: string;
  title: string | null;
  airDate: Date | null;
  stillUrl: string | null;
  mediaItemId: string | null;
  filePath: string | null;
  /**
   * Whether the episode's library-file link points at a file the scanner
   * has marked gone (#639 review); the JS form of the rule reads it.
   */
  libraryFileGone: boolean;
  /** Raw jsonb quality slot; parsed by toDetailEpisodeDto (parse-never-guess). */
  quality: unknown;
}

export interface TvSeriesDetailRow {
  series: TvSeriesLibraryRow;
  /** Stats for this series alone. */
  stats: TvSeriesStatsDto;
  /** Representative quality (#124), same rule as the list surface. */
  bestQuality: TvEpisodeQuality | null;
  episodes: TvSeriesDetailEpisodeRow[];
}

/** Per-episode facts for one series' summary (#590). */
export interface TvSeriesSummaryEpisodeRow extends TvSeriesEpisodeStatRow {
  seasonNumber: number;
}

/** A series and its seasons, without the episodes themselves (#590). */
export interface TvSeriesSummaryRow {
  series: TvSeriesLibraryEntry;
  seasons: TvSeasonSummaryDto[];
  newestSeason: number | null;
}

/** One episode of a season (#590). */
export interface TvSeasonEpisodeRow extends TvSeriesDetailEpisodeRow {
  /** Whether the missing list counts it. */
  missing: boolean;
  /** Whether a player of Mediarr can open its file (#612). */
  canPlay: boolean;
}

export interface TvSeriesStore {
  /**
   * Every tracked series with its profile join, episode stats and
   * representative quality, ordered by title. `now` drives the "aired" stat
   * with the missing view's predicate (air date strictly in the past). A
   * search looks at the title.
   */
  listSeries(now: Date, query?: ListQuery): Promise<TvSeriesLibraryEntry[]>;
  /** How many series listSeries finds across all pages. */
  countSeries(q?: string): Promise<number>;
  /** The detail surface for one series; null when no such series exists. */
  getSeriesDetail(id: string, now: Date): Promise<TvSeriesDetailRow | null>;
  /** One series with its seasons counted; null when no such series exists. */
  getSeriesSummary(id: string, now: Date): Promise<TvSeriesSummaryRow | null>;
  /** One season's episodes, in no set order; empty when there are none. */
  listSeasonEpisodes(id: string, seasonNumber: number, now: Date): Promise<TvSeasonEpisodeRow[]>;
}

function emptyStats(): TvSeriesStatsDto {
  return { total: 0, aired: 0, withFile: 0, missing: 0 };
}

/**
 * Aggregates episode stats per series from one flat query. The predicates
 * mirror the calendar/missing views exactly — aired = air date strictly
 * before `now`, withFile = the has-file rule (#638) — and live in JS so
 * the counts share one definition and are unit testable without a
 * database.
 */
export function aggregateEpisodeStatsBySeries(
  rows: readonly TvSeriesEpisodeStatRow[],
  now: Date,
): Map<string, TvSeriesStatsDto> {
  const bySeries = new Map<string, TvSeriesStatsDto>();
  for (const row of rows) {
    let stats = bySeries.get(row.seriesId);
    if (stats === undefined) {
      stats = emptyStats();
      bySeries.set(row.seriesId, stats);
    }
    stats.total += 1;
    if (row.airDate !== null && row.airDate.getTime() < now.getTime()) {
      stats.aired += 1;
    }
    if (hasFile(row)) {
      stats.withFile += 1;
    }
    if (row.missing) stats.missing += 1;
  }
  return bySeries;
}

/**
 * The representative-quality rule (issue #124): the best graded quality
 * among episodes that HAVE FILES. Ranking reuses qualityRank — the catalog
 * position #109/#110 made the source of truth for "better" — and the jsonb
 * slot is parsed never-guessed (#112's rule), so a malformed slot can
 * neither win the badge nor crash the grid.
 */
export function pickBestQuality(
  episodes: readonly { quality: unknown; hasFile: boolean }[],
): TvEpisodeQuality | null {
  let best: TvEpisodeQuality | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const episode of episodes) {
    if (!episode.hasFile) continue;
    const quality = parseEpisodeQuality(episode.quality);
    if (quality === null) continue;
    const rank = qualityRank(quality);
    // qualityRank is null only for pairs outside the catalog — parse
    // already enforces the enum, so this is defensive, never a guess.
    if (rank === null || rank >= bestRank) continue;
    bestRank = rank;
    best = quality;
  }
  return best;
}

function leadingEpisodeNumber(episodeNumber: string): number {
  const match = /^\d+/.exec(episodeNumber);
  return match === null ? Number.POSITIVE_INFINITY : Number(match[0]);
}

/**
 * Display order within a season: episode numbers are text (multi-episode
 * rows use ranges like "5-6"), so plain lexicographic order would sort
 * "10" before "2". Compare by the leading integer instead — ranges sort by
 * their start — with the raw text as tie-breaker; unparseable numbers sort
 * last.
 */
export function compareEpisodeNumbers(a: string, b: string): number {
  const numA = leadingEpisodeNumber(a);
  const numB = leadingEpisodeNumber(b);
  if (numA !== numB) {
    // Infinity never participates in arithmetic — it sorts last on its own.
    if (numA === Number.POSITIVE_INFINITY) return 1;
    if (numB === Number.POSITIVE_INFINITY) return -1;
    return numA - numB;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Serializes a detail episode row; the quality slot follows #112's rule. */
export function toDetailEpisodeDto(row: TvSeriesDetailEpisodeRow): TvSeriesDetailEpisodeDto {
  return {
    episodeId: row.episodeId,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    title: row.title,
    airDate: row.airDate?.toISOString() ?? null,
    stillUrl: row.stillUrl,
    hasFile: hasFile(row),
    quality: parseEpisodeQuality(row.quality),
  };
}

/** Groups detail episodes into seasons, each in display order. */
export function groupSeasons(
  episodes: readonly TvSeriesDetailEpisodeRow[],
): TvSeriesDetailSeasonDto[] {
  const bySeason = new Map<number, TvSeriesDetailEpisodeRow[]>();
  for (const episode of episodes) {
    const list = bySeason.get(episode.seasonNumber);
    if (list === undefined) {
      bySeason.set(episode.seasonNumber, [episode]);
    } else {
      list.push(episode);
    }
  }
  return [...bySeason.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seasonNumber, list]) => ({
      seasonNumber,
      episodes: [...list]
        .sort((x, y) => compareEpisodeNumbers(x.episodeNumber, y.episodeNumber))
        .map(toDetailEpisodeDto),
    }));
}

/** Counts the episodes of each season, in ascending order (#590). */
export function summarizeSeasons(
  episodes: readonly Pick<TvSeriesSummaryEpisodeRow, 'seasonNumber' | 'missing'>[],
): TvSeasonSummaryDto[] {
  const bySeason = new Map<number, TvSeasonSummaryDto>();
  for (const { seasonNumber, missing } of episodes) {
    const season = bySeason.get(seasonNumber) ?? { seasonNumber, episodes: 0, missing: 0 };
    season.episodes += 1;
    if (missing) season.missing += 1;
    bySeason.set(seasonNumber, season);
  }
  return [...bySeason.values()].sort((a, b) => a.seasonNumber - b.seasonNumber);
}

/**
 * The season with the newest episode that has aired (#590). Specials only
 * count when there is nothing else: one between two seasons must not hide
 * the series itself. Before anything has aired, it is the first season.
 */
export function pickNewestSeason(
  episodes: readonly Pick<TvSeriesSummaryEpisodeRow, 'seasonNumber' | 'airDate'>[],
  now: Date,
): number | null {
  const regular = episodes.filter(({ seasonNumber }) => seasonNumber !== 0);
  const candidates = regular.length > 0 ? regular : episodes;
  let first: number | null = null;
  let newest: { seasonNumber: number; airedAt: number } | null = null;
  for (const { seasonNumber, airDate } of candidates) {
    first = Math.min(first ?? seasonNumber, seasonNumber);
    const airedAt = airDate?.getTime() ?? Number.POSITIVE_INFINITY;
    if (airedAt >= now.getTime()) continue;
    const isNewer =
      newest === null ||
      airedAt > newest.airedAt ||
      // Two seasons released on one day: the later one.
      (airedAt === newest.airedAt && seasonNumber > newest.seasonNumber);
    if (isNewer) newest = { seasonNumber, airedAt };
  }
  return newest?.seasonNumber ?? first;
}

function episodeState(row: TvSeasonEpisodeRow, now: Date): TvEpisodeState {
  if (hasFile(row)) return 'inLibrary';
  if (row.missing) return 'missing';
  return row.airDate !== null && row.airDate.getTime() < now.getTime() ? 'untracked' : 'notAired';
}

/** Serializes one season, its episodes in display order (#590). */
export function toSeasonDto(
  seasonNumber: number,
  episodes: readonly TvSeasonEpisodeRow[],
  now: Date,
): TvSeriesSeasonDto {
  return {
    seasonNumber,
    episodes: [...episodes]
      .sort((a, b) => compareEpisodeNumbers(a.episodeNumber, b.episodeNumber))
      .map((row) => ({
        ...toDetailEpisodeDto(row),
        state: episodeState(row, now),
        canPlay: row.canPlay,
      })),
  };
}

/** Serializes the summary: the list-item shape plus what the seasons hold (#590). */
export function toSeriesSummaryDto(row: TvSeriesSummaryRow): TvSeriesSummaryDto {
  return {
    ...toSeriesListItemDto(row.series),
    overview: row.series.overview,
    path: row.series.path,
    seasons: row.seasons,
    newestSeason: row.newestSeason,
  };
}

/** Serializes a library entry into the shared grid/list DTO shape. */
export function toSeriesListItemDto(entry: TvSeriesLibraryEntry): TvSeriesListItemDto {
  return {
    id: entry.id,
    title: entry.title,
    tmdbId: entry.tmdbId,
    monitored: entry.monitored,
    qualityProfileId: entry.qualityProfileId,
    qualityProfileName: entry.qualityProfileName,
    posterUrl: entry.posterUrl ?? artworkUrl('series', entry.id, 'cover', entry.coverVersion),
    // Wide artwork (#586): TMDB path when stored, the backdrop of one
    // episode's media item through the proxy otherwise — a series row
    // carries no item link of its own, the episodes stand in (#586 review).
    ...backdropUrlsFor({
      ...entry,
      own: { kind: 'series', id: entry.id, version: entry.backdropVersion },
    }),
    status: entry.status,
    network: entry.network,
    firstAiredAt: entry.firstAiredAt?.toISOString() ?? null,
    stats: entry.stats,
    bestQuality: entry.bestQuality,
  };
}

/** Serializes the detail surface: the list-item shape plus seasons tree. */
export function toSeriesDetailDto(row: TvSeriesDetailRow): TvSeriesDetailDto {
  return {
    ...toSeriesListItemDto({
      ...row.series,
      stats: row.stats,
      bestQuality: row.bestQuality,
    }),
    overview: row.series.overview,
    path: row.series.path,
    seasons: groupSeasons(row.episodes),
  };
}

export function createTvSeriesStore(db: MediarrDb): TvSeriesStore {
  // Built per query so constructing the store never touches ctx.db — the
  // module builds it eagerly at router creation (same as the calendar store).
  function seriesBase() {
    return db
      .select({
        id: schema.tvSeries.id,
        title: schema.tvSeries.title,
        tmdbId: schema.tvSeries.tmdbId,
        monitored: schema.tvSeries.monitored,
        qualityProfileId: schema.tvSeries.qualityProfileId,
        qualityProfileName: schema.qualityProfiles.name,
        overview: schema.tvSeries.overview,
        posterUrl: schema.tvSeries.posterUrl,
        backdropPath: schema.tvSeries.backdropPath,
        coverVersion: artworkVersion('series', 'cover'),
        backdropVersion: artworkVersion('series', 'backdrop'),
        status: schema.tvSeries.status,
        network: schema.tvSeries.network,
        firstAiredAt: schema.tvSeries.firstAiredAt,
        path: schema.tvSeries.path,
      })
      .from(schema.tvSeries)
      // The shared profile table (#205): the join also pins the module, so
      // a cross-module id — reachable only through manual DB edits — can
      // never surface another module's profile name.
      .leftJoin(
        schema.qualityProfiles,
        and(
          eq(schema.tvSeries.qualityProfileId, schema.qualityProfiles.id),
          eq(schema.qualityProfiles.module, 'tv'),
        ),
      );
  }

  /** The missing list's own condition as a column; without a date it is null. */
  const isMissing = (now: Date) => sql<boolean>`coalesce(${tvMissingEpisodes(now)}, false)`;

  async function episodeStatRows(now: Date, seriesIds?: string[]): Promise<TvSeriesEpisodeStatRow[]> {
    const query = db
      .select({
        seriesId: schema.tvSeasons.seriesId,
        airDate: schema.tvEpisodes.airDate,
        mediaItemId: schema.tvEpisodes.mediaItemId,
        filePath: schema.tvEpisodes.filePath,
        // The gone mark of the episode's library file (#639 review): the
        // JS form of the rule answers it from the fetched row.
        libraryFileGone: libraryFileGone(schema.tvEpisodes.libraryFileId),
        quality: schema.tvEpisodes.quality,
        missing: isMissing(now),
      })
      .from(schema.tvEpisodes)
      .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id));
    if (seriesIds === undefined) {
      return query;
    }
    return query.where(inArray(schema.tvSeasons.seriesId, seriesIds));
  }

  /**
   * One media item per series whose episodes carry a backdrop (#586
   * review): the series row has no item link of its own, but its episodes
   * do — Plex files the show's art on the episode's own record, and
   * Jellyfin sends the parent's backdrop reference with it. Only series
   * that still need a fallback are queried; every episode of a show
   * carries the same show art, so the first in season/episode order wins —
   * the ordering exists to keep the pick stable across runs, not to judge
   * anything.
   */
  async function episodeBackdropItems(
    seriesIds: string[],
  ): Promise<Map<string, { mediaItemId: string; mediaItemBackdropKey: string }>> {
    const rows = await db
      .select({
        seriesId: schema.tvSeasons.seriesId,
        mediaItemId: schema.tvEpisodes.mediaItemId,
        mediaItemBackdropKey: schema.mediaItems.backdropKey,
      })
      .from(schema.tvEpisodes)
      .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
      .innerJoin(schema.mediaItems, eq(schema.tvEpisodes.mediaItemId, schema.mediaItems.id))
      .where(
        and(
          inArray(schema.tvSeasons.seriesId, seriesIds),
          isNotNull(schema.mediaItems.backdropKey),
        ),
      )
      .orderBy(asc(schema.tvSeasons.seasonNumber), asc(schema.tvEpisodes.episodeNumber));
    const bySeries = new Map<string, { mediaItemId: string; mediaItemBackdropKey: string }>();
    for (const row of rows) {
      if (row.mediaItemId === null || row.mediaItemBackdropKey === null) continue;
      if (!bySeries.has(row.seriesId)) {
        bySeries.set(row.seriesId, {
          mediaItemId: row.mediaItemId,
          mediaItemBackdropKey: row.mediaItemBackdropKey,
        });
      }
    }
    return bySeries;
  }

  /** The fallback pair one series row resolves to (#586 review). */
  function backdropFallbackFields(
    fallback: { mediaItemId: string; mediaItemBackdropKey: string } | undefined,
  ): { mediaItemId: string | null; mediaItemBackdropKey: string | null } {
    return {
      mediaItemId: fallback?.mediaItemId ?? null,
      mediaItemBackdropKey: fallback?.mediaItemBackdropKey ?? null,
    };
  }

  /** The same media-server fallback as the list surface (#586 review). */
  async function withBackdropFallback(
    series: Awaited<ReturnType<typeof seriesBase>>[number],
  ): Promise<TvSeriesLibraryRow> {
    const fallback =
      series.backdropPath === null
        ? (await episodeBackdropItems([series.id])).get(series.id)
        : undefined;
    return { ...series, ...backdropFallbackFields(fallback) };
  }

  const detailEpisodeColumns = {
    episodeId: schema.tvEpisodes.id,
    seasonNumber: schema.tvSeasons.seasonNumber,
    episodeNumber: schema.tvEpisodes.episodeNumber,
    title: schema.tvEpisodes.title,
    airDate: schema.tvEpisodes.airDate,
    stillUrl: schema.tvEpisodes.stillUrl,
    mediaItemId: schema.tvEpisodes.mediaItemId,
    filePath: schema.tvEpisodes.filePath,
    // The gone mark of the episode's library file (#639 review): the
    // JS form of the rule answers it from the fetched row.
    libraryFileGone: libraryFileGone(schema.tvEpisodes.libraryFileId),
    quality: schema.tvEpisodes.quality,
  };

  return {
    async listSeries(now, query = {}) {
      const seriesRows = await onPage(
        seriesBase()
          .where(containsText(query.q, schema.tvSeries.title))
          .orderBy(asc(schema.tvSeries.title), asc(schema.tvSeries.id))
          .$dynamic(),
        query,
      );
      // A page needs only its own episodes. The full list reads them all
      // instead of naming every series in the query.
      const statRows = await episodeStatRows(
        now,
        query.limit === undefined ? undefined : seriesRows.map((row) => row.id),
      );
      const stats = aggregateEpisodeStatsBySeries(statRows, now);
      // The badge groups the slots per series and lets pickBestQuality
      // apply the one ranking rule (files-only, never-guessed).
      const slotsBySeries = new Map<string, { quality: unknown; hasFile: boolean }[]>();
      for (const row of statRows) {
        const bucket = slotsBySeries.get(row.seriesId);
        const input = {
          quality: row.quality,
          hasFile: hasFile(row),
        };
        if (bucket === undefined) {
          slotsBySeries.set(row.seriesId, [input]);
        } else {
          bucket.push(input);
        }
      }
      // The media-server fallback only matters for series without a stored
      // TMDB backdrop (#586 review); one query covers exactly those.
      const fallbackIds = seriesRows
        .filter((row) => row.backdropPath === null)
        .map((row) => row.id);
      const episodeBackdrops: Map<string, { mediaItemId: string; mediaItemBackdropKey: string }> =
        fallbackIds.length > 0 ? await episodeBackdropItems(fallbackIds) : new Map();
      return seriesRows.map((row) => ({
        ...row,
        ...backdropFallbackFields(
          row.backdropPath === null ? episodeBackdrops.get(row.id) : undefined,
        ),
        stats: stats.get(row.id) ?? emptyStats(),
        bestQuality: pickBestQuality(slotsBySeries.get(row.id) ?? []),
      }));
    },

    async countSeries(q) {
      return db.$count(schema.tvSeries, containsText(q, schema.tvSeries.title));
    },

    async getSeriesDetail(id, now) {
      const [series] = await seriesBase().where(eq(schema.tvSeries.id, id)).limit(1);
      if (series === undefined) {
        return null;
      }
      const stats =
        aggregateEpisodeStatsBySeries(await episodeStatRows(now, [id]), now).get(id) ?? emptyStats();
      const episodes = await db
        .select(detailEpisodeColumns)
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        .where(eq(schema.tvSeasons.seriesId, id))
        .orderBy(asc(schema.tvSeasons.seasonNumber));
      return {
        series: await withBackdropFallback(series),
        stats,
        bestQuality: pickBestQuality(
          episodes.map((row) => ({
            quality: row.quality,
            hasFile: hasFile(row),
          })),
        ),
        episodes,
      };
    },

    async getSeriesSummary(id, now) {
      const [series] = await seriesBase().where(eq(schema.tvSeries.id, id)).limit(1);
      if (series === undefined) {
        return null;
      }
      const episodes: TvSeriesSummaryEpisodeRow[] = await db
        .select({
          seriesId: schema.tvSeasons.seriesId,
          seasonNumber: schema.tvSeasons.seasonNumber,
          airDate: schema.tvEpisodes.airDate,
          mediaItemId: schema.tvEpisodes.mediaItemId,
          filePath: schema.tvEpisodes.filePath,
          // The gone mark of the episode's library file (#639 review): the
          // JS form of the rule answers it from the fetched row.
          libraryFileGone: libraryFileGone(schema.tvEpisodes.libraryFileId),
          quality: schema.tvEpisodes.quality,
          missing: isMissing(now),
        })
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        .where(eq(schema.tvSeasons.seriesId, id));
      return {
        series: {
          ...(await withBackdropFallback(series)),
          stats: aggregateEpisodeStatsBySeries(episodes, now).get(id) ?? emptyStats(),
          bestQuality: pickBestQuality(
            episodes.map((row) => ({
              quality: row.quality,
              hasFile: hasFile(row),
            })),
          ),
        },
        seasons: summarizeSeasons(episodes),
        newestSeason: pickNewestSeason(episodes, now),
      };
    },

    async listSeasonEpisodes(id, seasonNumber, now) {
      return db
        .select({
          ...detailEpisodeColumns,
          missing: isMissing(now),
          canPlay: libraryFilePlays(schema.tvEpisodes.libraryFileId),
        })
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        .where(
          and(eq(schema.tvSeasons.seriesId, id), eq(schema.tvSeasons.seasonNumber, seasonNumber)),
        );
    },
  };
}
