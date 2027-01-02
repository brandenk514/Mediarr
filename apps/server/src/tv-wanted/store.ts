import { and, asc, eq, inArray, lt, ne, not, sql } from 'drizzle-orm';
import { containsText, schema, type MediarrDb } from '@mediarr/db';
import { tvEpisodeHasFile } from '@mediarr/module-tv';
import {
  ASKED_AT,
  askedFor,
  dueForSearch,
  longestWaitingFirst,
  type WantedGetStore,
} from '../wanted-search/queue.js';

/**
 * Persistence surface for the wanted-episode sweep (#29): which episodes
 * are missing (aired, monitored, no file) and when the sweep last looked
 * at each. Same test seam as every other store — the sweep runs against a
 * fake without a live Postgres.
 */
export interface TvWantedEpisodeRow {
  episodeId: string;
  /** Episode numbers are text: multi-episode rows carry ranges ("5-6"). */
  episodeNumber: string;
  seasonNumber: number;
  seriesId: string;
  seriesTitle: string;
  /** The series' assigned profile; null → the module's default. */
  qualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface TvWantedStore extends WantedGetStore<TvWantedEpisodeRow> {
  /**
   * Missing episodes eligible for a search: aired, monitored (series AND
   * episode — an unmonitored series is never auto-searched, a stricter
   * scope than the calendar's /missing view), no file, and not searched
   * within the cooldown. Never-searched episodes sort first (coalesced to
   * -infinity), then least-recently-searched, then oldest aired — a
   * backlog of unmatchable releases can't starve the queue.
   * Single-episode rows only: a range ("5-6") can't be addressed by an
   * SxxExx query, so those stay manual grabs.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    now: Date,
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<TvWantedEpisodeRow[]>;
  /**
   * The season's file-less episodes among `episodeNumbers` — what a release
   * covering several episodes will fill, beyond the one it was searched for.
   */
  missingEpisodeIds(
    seriesId: string,
    seasonNumber: number,
    episodeNumbers: number[],
  ): Promise<string[]>;
  /** The episode with this number, whether it has a file or not. */
  episodeId(seriesId: string, seasonNumber: number, episodeNumber: number): Promise<string | null>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(episodeIds: string[], at: Date): Promise<void>;
}

export function createTvWantedStore(db: MediarrDb): TvWantedStore {
  const episodes = schema.tvEpisodes;
  const seasons = schema.tvSeasons;
  const series = schema.tvSeries;
  const columns = {
    episodeId: episodes.id,
    episodeNumber: episodes.episodeNumber,
    seasonNumber: seasons.seasonNumber,
    seriesId: series.id,
    seriesTitle: series.title,
    qualityProfileId: series.qualityProfileId,
    lastWantedSearchAt: episodes.lastWantedSearchAt,
  };
  /** The sweep's rule, without its cooldown. */
  const isWanted = (now: Date) =>
    and(
      eq(series.monitored, true),
      eq(episodes.monitored, true),
      // Specials (season 0) are never auto-searched (#297).
      ne(seasons.seasonNumber, 0),
      // The missing-episode definition the calendar uses (#26): aired
      // and file-less — the has-file rule (#638) inverted. The
      // comparison against a nullable air date already excludes
      // unaired rows.
      lt(episodes.airDate, now),
      not(tvEpisodeHasFile()),
      sql`${episodes.episodeNumber} ~ '^[0-9]+$'`,
    );

  return {
    async listWanted(now, cooldownBefore, limit, excludeIds) {
      const rows = await db
        .select(columns)
        .from(episodes)
        .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
        .innerJoin(series, eq(seasons.seriesId, series.id))
        .where(and(isWanted(now), dueForSearch(episodes, cooldownBefore, excludeIds)))
        .orderBy(longestWaitingFirst(episodes), asc(episodes.airDate))
        .limit(limit);
      return rows;
    },

    async missingEpisodeIds(seriesId, seasonNumber, episodeNumbers) {
      if (episodeNumbers.length === 0) {
        return [];
      }
      const rows = await db
        .select({ episodeId: episodes.id })
        .from(episodes)
        .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
        .where(
          and(
            eq(seasons.seriesId, seriesId),
            eq(seasons.seasonNumber, seasonNumber),
            inArray(episodes.episodeNumber, episodeNumbers.map(String)),
            // The has-file rule (#638) inverted: the season's file-less
            // episodes among the ones the release names.
            not(tvEpisodeHasFile()),
          ),
        );
      return rows.map((row) => row.episodeId);
    },

    async episodeId(seriesId, seasonNumber, episodeNumber) {
      const [found] = await db
        .select({ episodeId: episodes.id })
        .from(episodes)
        .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
        .where(
          and(
            eq(seasons.seriesId, seriesId),
            eq(seasons.seasonNumber, seasonNumber),
            eq(episodes.episodeNumber, String(episodeNumber)),
          ),
        )
        .limit(1);
      return found?.episodeId ?? null;
    },

    async getTarget(id) {
      const [found] = await db
        .select({
          row: columns,
          lacksFile: sql<boolean>`${not(tvEpisodeHasFile())}`,
          quality: episodes.quality,
        })
        .from(episodes)
        .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
        .innerJoin(series, eq(seasons.seriesId, series.id))
        .where(eq(episodes.id, id))
        .limit(1);
      if (found === undefined) {
        return null;
      }
      const { row, lacksFile, quality } = found;
      return { row, lacksFile, qualities: lacksFile ? [] : [quality] };
    },

    async ask({ q, seriesId }, now, searchedBefore, excludeIds) {
      const asked = await db
        .update(episodes)
        .set({ lastWantedSearchAt: ASKED_AT })
        .where(
          inArray(
            episodes.id,
            db
              .select({ id: episodes.id })
              .from(episodes)
              .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
              .innerJoin(series, eq(seasons.seriesId, series.id))
              .where(
                and(
                  isWanted(now),
                  containsText(q, series.title, episodes.title),
                  seriesId === undefined ? undefined : eq(series.id, seriesId),
                  dueForSearch(episodes, searchedBefore, excludeIds),
                ),
              ),
          ),
        )
        .returning({ id: episodes.id });
      return asked.length;
    },

    async askedIds(now) {
      const rows = await db
        .select({ id: episodes.id })
        .from(episodes)
        .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
        .innerJoin(series, eq(seasons.seriesId, series.id))
        .where(and(isWanted(now), askedFor(episodes)));
      return rows.map(({ id }) => id);
    },

    async markSearched(episodeIds, at) {
      if (episodeIds.length === 0) {
        return;
      }
      await db
        .update(episodes)
        .set({ lastWantedSearchAt: at })
        .where(inArray(episodes.id, episodeIds));
    },
  };
}