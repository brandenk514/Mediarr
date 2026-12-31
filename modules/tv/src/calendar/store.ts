import { and, asc, count, eq, gte, lte, lt, ne, not, or, type SQL } from 'drizzle-orm';
import { artworkVersion, containsText, onPage, schema, type MediarrDb } from '@mediarr/db';
import { hasFile, libraryFileGone, tvEpisodeHasFile } from '../library/has-file.js';
import {
  TV_EPISODE_QUALITY,
  type ListQuery,
  type TvCalendarEpisodeDto,
  type TvEpisodeQuality,
  type TvMissingEpisodeDto,
  artworkUrl,
  backdropUrlsFor,
} from '@mediarr/shared';

/**
 * Query surface the calendar / missing-episode routes (issue #102) need, so
 * route logic is testable without a live Postgres — same pattern as
 * TvImportStore in import/store.ts.
 */

/** One episode joined to its series/season context, with the series' artwork. */
export interface TvCalendarEpisodeRow {
  episodeId: string;
  seriesId: string;
  seriesTitle: string;
  seasonNumber: number;
  episodeNumber: string;
  title: string | null;
  airDate: Date;
  stillUrl: string | null;
  monitored: boolean;
  mediaItemId: string | null;
  filePath: string | null;
  /**
   * Whether the episode's library-file link points at a file the scanner
   * has marked gone (#639 review); the JS form of the rule reads it.
   */
  libraryFileGone: boolean;
  /** Raw jsonb quality slot; parsed by toCalendarEpisodeDto (#112 badges). */
  quality: unknown;
  /**
   * The series' stored artwork — every row the base() query builds carries
   * it: the missing list (#593) shows it, and the cross-module calendar's
   * TV entries (#596 review) fall back to the series' poster when an
   * episode has no still of its own.
   */
  seriesPosterUrl: string | null;
  /** Bare TMDB backdrop path (#586, #593). */
  seriesBackdropPath: string | null;
  /** The pictures from the series' folder (#644), for what TMDB has none of. */
  seriesCoverVersion: string | null;
  seriesBackdropVersion: string | null;
}

/**
 * A missing episode's row (#510/#593): the calendar row shape — the
 * series' artwork rides every row the base() query builds, so the name
 * says its consumers show that artwork, nothing more.
 */
export type TvMissingEpisodeRow = TvCalendarEpisodeRow;

export interface TvCalendarStore {
  /**
   * Episodes with an air date inside [start, end] (both bounds inclusive),
   * ordered by air date then series title. Episodes without an air date can
   * be neither upcoming nor missing, so they never appear. Nor do the
   * file-less episodes that the refresh adds to an unmonitored series: they
   * are only there to tell whether it is complete (#341).
   */
  listEpisodesInWindow(start: Date, end: Date): Promise<TvCalendarEpisodeRow[]>;
  /**
   * Sonarr's missing definition: monitored ∧ aired (airDate strictly before
   * `now`) ∧ no file linked — the has-file rule (#638) inverted. Unaired or
   * unmonitored episodes are never "missing"; episode air date drives this,
   * not the series-level monitored flag. Specials (season 0) are left out
   * like the wanted sweep leaves them out (#297): rows tracked before that
   * rule are still monitored, and nothing in the UI can change it. A search
   * looks at the series and episode titles.
   */
  listMissingEpisodes(now: Date, query?: ListQuery): Promise<TvMissingEpisodeRow[]>;
  /** How many episodes listMissingEpisodes finds across all pages. */
  countMissingEpisodes(now: Date, q?: string): Promise<number>;
}

/**
 * The jsonb quality slot holds a TV_EPISODE_QUALITY value when grading
 * (#110) wrote one; anything else — null, legacy rows, corruption — is
 * reported as ungraded rather than guessed at. Exported for reuse by the
 * series detail surface (issue #123) so both parse with one rule.
 */
export function parseEpisodeQuality(value: unknown): TvEpisodeQuality | null {
  const parsed = TV_EPISODE_QUALITY.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Serializes a store row into the shared calendar/missing DTO shape. */
export function toCalendarEpisodeDto(row: TvCalendarEpisodeRow): TvCalendarEpisodeDto {
  return {
    episodeId: row.episodeId,
    seriesId: row.seriesId,
    seriesTitle: row.seriesTitle,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    title: row.title,
    airDate: row.airDate.toISOString(),
    stillUrl: row.stillUrl,
    monitored: row.monitored,
    hasFile: hasFile(row),
    quality: parseEpisodeQuality(row.quality),
  };
}

/** The series' stored artwork, for a list that mixes episodes of many series. */
export function seriesArtworkUrls(
  row: Pick<
    TvMissingEpisodeRow,
    | 'seriesId'
    | 'seriesPosterUrl'
    | 'seriesBackdropPath'
    | 'seriesCoverVersion'
    | 'seriesBackdropVersion'
  >,
): Pick<TvMissingEpisodeDto, 'seriesPosterUrl' | 'seriesBackdropUrl'> {
  return {
    seriesPosterUrl:
      row.seriesPosterUrl ?? artworkUrl('series', row.seriesId, 'cover', row.seriesCoverVersion),
    seriesBackdropUrl: backdropUrlsFor({
      backdropPath: row.seriesBackdropPath,
      own: { kind: 'series', id: row.seriesId, version: row.seriesBackdropVersion },
    }).backdropUrl,
  };
}

export function toMissingEpisodeDto(row: TvMissingEpisodeRow): TvMissingEpisodeDto {
  return { ...toCalendarEpisodeDto(row), ...seriesArtworkUrls(row) };
}

/**
 * The TV page's tracked-episode population (#510): aired, monitored and
 * outside season 0 — the base rule the missing list counts over. Exported
 * as a condition builder so other surfaces (the statistics overview, #261)
 * count with the same rule instead of a copy that can drift (#510: "reuse
 * or extract the existing conditions").
 */
export function tvTrackedEpisodes(now: Date): SQL {
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(
    lt(schema.tvEpisodes.airDate, now),
    eq(schema.tvEpisodes.monitored, true),
    ne(schema.tvSeasons.seasonNumber, 0),
  ) as SQL;
}

/**
 * Sonarr's missing definition (#510's TV rule): the tracked population with
 * no file linked — the has-file rule (#638) inverted. Unaired or
 * unmonitored episodes are never "missing"; episode air date drives this,
 * not the series-level monitored flag. Specials (season 0) are left out
 * like the wanted sweep leaves them out (#297): rows tracked before that
 * rule are still monitored, and nothing in the UI can change it. The
 * calendar's /missing list and the statistics count with this one rule;
 * the wanted sweep adds its own scope on top (#297). A search looks at the
 * series and episode titles on top of it.
 */
export function tvMissingEpisodes(now: Date): SQL {
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(tvTrackedEpisodes(now), not(tvEpisodeHasFile())) as SQL;
}

export function createTvCalendarStore(db: MediarrDb): TvCalendarStore {
  // Built per query so constructing the store never touches ctx.db — the
  // module builds it eagerly at router creation.
  function base() {
    return db
      .select({
        episodeId: schema.tvEpisodes.id,
        seriesId: schema.tvSeries.id,
        seriesTitle: schema.tvSeries.title,
        seasonNumber: schema.tvSeasons.seasonNumber,
        episodeNumber: schema.tvEpisodes.episodeNumber,
        title: schema.tvEpisodes.title,
        airDate: schema.tvEpisodes.airDate,
        stillUrl: schema.tvEpisodes.stillUrl,
        monitored: schema.tvEpisodes.monitored,
        mediaItemId: schema.tvEpisodes.mediaItemId,
        filePath: schema.tvEpisodes.filePath,
        // The gone mark of the episode's library file (#639 review): the
        // JS form of the rule answers it from the fetched row.
        libraryFileGone: libraryFileGone(schema.tvEpisodes.libraryFileId),
        quality: schema.tvEpisodes.quality,
        seriesPosterUrl: schema.tvSeries.posterUrl,
        seriesBackdropPath: schema.tvSeries.backdropPath,
        seriesCoverVersion: artworkVersion('series', 'cover'),
        seriesBackdropVersion: artworkVersion('series', 'backdrop'),
      })
      .from(schema.tvEpisodes)
      .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
      .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id));
  }
  // The id settles ties (a season released on one day), so callers that page
  // through a list never see a row twice or miss one.
  const order = [
    asc(schema.tvEpisodes.airDate),
    asc(schema.tvSeries.title),
    asc(schema.tvEpisodes.id),
  ];

  function isMissing(now: Date, q?: string) {
    return and(
      tvMissingEpisodes(now),
      containsText(q, schema.tvSeries.title, schema.tvEpisodes.title),
    );
  }

  return {
    async listEpisodesInWindow(start, end) {
      // gte/lte against a nullable column already excludes NULL air dates.
      const rows = await base()
        .where(
          and(
            gte(schema.tvEpisodes.airDate, start),
            lte(schema.tvEpisodes.airDate, end),
            or(
              eq(schema.tvEpisodes.monitored, true),
              eq(schema.tvSeasons.seasonNumber, 0),
              tvEpisodeHasFile(),
            ),
          ),
        )
        .orderBy(...order);
      return rows.map((row) => ({ ...row, airDate: row.airDate as Date }));
    },

    async listMissingEpisodes(now, query = {}) {
      const rows = await onPage(
        base()
          .where(isMissing(now, query.q))
          .orderBy(...order)
          .$dynamic(),
        query,
      );
      return rows.map((row) => ({ ...row, airDate: row.airDate as Date }));
    },

    async countMissingEpisodes(now, q) {
      const [row] = await db
        .select({ total: count() })
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id))
        .where(isMissing(now, q));
      return row?.total ?? 0;
    },
  };
}
