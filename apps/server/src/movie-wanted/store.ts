import { and, asc, eq, inArray, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { movieReleased } from '@mediarr/module-movies';
import { dueForSearch, longestWaitingFirst } from '../wanted-search/queue.js';

/**
 * The tracked-movie population (#510): monitored movies that are released
 * or already have a file — the base the have/missing counts run over. "Have"
 * is this population minus the missing rows, so an unreleased movie without
 * a file (#519) must be in neither: counted here, it would show as owned.
 * The movie counterpart of the air-date bound in tvTrackedEpisodes.
 * Exported as a condition builder so the statistics overview (#261) counts
 * with the page's and the sweep's rule instead of a copy that can drift.
 */
export function trackedMovies(now: Date): SQL {
  const { monitored, filePath, mediaItemId } = schema.movies;
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(
    eq(monitored, true),
    or(isNotNull(filePath), isNotNull(mediaItemId), movieReleased(now)),
  ) as SQL;
}

/**
 * The missing-movie rule the movie page and the sweep share (#510):
 * monitored, no file on disk, no synced media-server item — #26's posture:
 * media-item-linked rows are managed by the sync/attribution flow, never
 * auto-searched — and released (#519): a movie whose release dates have
 * not arrived is not missing, so the first sweep after its release picks
 * it up. The released rule lives in the movies module and rides here as
 * one condition, exported without the sweep's search cooldown so the
 * statistics overview (#261) counts with it.
 */
export function missingMovies(now: Date): SQL {
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(
    eq(schema.movies.monitored, true),
    isNull(schema.movies.filePath),
    isNull(schema.movies.mediaItemId),
    movieReleased(now),
  ) as SQL;
}

/**
 * Persistence surface for the wanted-movie sweep (#145): which movies are
 * missing (monitored, no file) and when the sweep last looked at each.
 * Mirrors the wanted-episode store (#29) — movies are flat, so there is no
 * season/episode join and no air-date ordering (createdAt is the tracked
 * order). Same test seam as every other store — the sweep runs against a
 * fake without a live Postgres.
 */
export interface MovieWantedRow {
  movieId: string;
  title: string;
  year: number | null;
  /** The movie's assigned profile; null → the module's default. */
  qualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface MovieWantedStore {
  /**
   * Missing movies eligible for a search: monitored, no file on disk and
   * no synced media-server item — the same missing definition the TV
   * sweep uses (#26's posture: media-item-linked rows are managed by the
   * sync/attribution flow, never auto-searched) — released (#519), and
   * not searched within the cooldown. Never-searched movies sort first
   * (coalesced to -infinity), then least-recently-searched, then oldest
   * tracked — a backlog of unmatchable releases can't starve the queue.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    now: Date,
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<MovieWantedRow[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(movieIds: string[], at: Date): Promise<void>;
}

export function createMovieWantedStore(db: MediarrDb): MovieWantedStore {
  const movies = schema.movies;

  return {
    async listWanted(now, cooldownBefore, limit, excludeIds) {
      return db
        .select({
          movieId: movies.id,
          title: movies.title,
          year: movies.year,
          qualityProfileId: movies.qualityProfileId,
          lastWantedSearchAt: movies.lastWantedSearchAt,
        })
        .from(movies)
        .where(
          and(
            missingMovies(now),
            dueForSearch(movies, cooldownBefore, excludeIds),
          ),
        )
        .orderBy(longestWaitingFirst(movies), asc(movies.createdAt))
        .limit(limit);
    },

    async markSearched(movieIds, at) {
      if (movieIds.length === 0) {
        return;
      }
      await db
        .update(movies)
        .set({ lastWantedSearchAt: at })
        .where(inArray(movies.id, movieIds));
    },
  };
}