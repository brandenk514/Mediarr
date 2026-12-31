import type { MovieMetadata } from '@mediarr/shared';
import {
  MovieMetadataError,
  type MovieMetadataErrorReason,
  type MovieMetadataProvider,
} from './types.js';
import type { MovieMetadataValues, MovieRefreshStore } from './refresh-store.js';

/**
 * Movie metadata refresh (issue #36): fills the provider-sourced columns
 * (overview, poster, missing year, collection membership) for every
 * identified movie, so the collection views have something to group and
 * the library rows carry display metadata.
 *
 * Scope: every movie with a provider id — NOT gated on monitored, unlike
 * the TV refresh (#103). One detail call per movie with no episode
 * explosion behind it, so a movie library can afford the full sweep;
 * the TMDB client's throttle still paces it.
 *
 * Provider values are write-through but never destructive: a null from
 * the provider leaves an existing value alone. That includes collections —
 * a movie TMDB reports without one KEEPS its existing link, because null
 * means "the provider has nothing to say", not "membership removed".
 * The release dates (#519) are the exception: there null IS an answer —
 * a successful run that reports none writes null over the stored dates,
 * so a postponed movie is not searched on its old date and a country
 * change never mixes two countries' calendars. A failed run keeps them.
 * The year of a movie with a file is backfill-only: the server/filename
 * year (#144) always wins. Without a file the year came from the provider
 * (add_movie, #218), so it follows the provider when a release date moves —
 * the wanted sweep skips releases that carry another year.
 */

/**
 * The release-date columns a successful getMovie reports for the
 * configured country (#519) — null-inclusive, because there a null IS an
 * answer: a date TMDB withdrew is gone, and a country change must not mix
 * two countries' calendars. Null when the provider reports no release
 * dates at all (a provider that does not track them keeps whatever is
 * stored); the add flow (#218) stores the same values with the movie.
 */
export type ReportedReleaseDates = Pick<
  MovieMetadataValues,
  'theatricalReleaseDate' | 'digitalReleaseDate' | 'physicalReleaseDate'
>;

export function reportedReleaseDates(meta: MovieMetadata): ReportedReleaseDates | null {
  if (
    meta.theatricalReleaseDate === undefined &&
    meta.digitalReleaseDate === undefined &&
    meta.physicalReleaseDate === undefined
  ) {
    return null;
  }
  return {
    theatricalReleaseDate: meta.theatricalReleaseDate ?? null,
    digitalReleaseDate: meta.digitalReleaseDate ?? null,
    physicalReleaseDate: meta.physicalReleaseDate ?? null,
  };
}

/**
 * The answers that say nothing about the movie, only that the provider cannot
 * tell now. The others — a movie that is gone, an unparseable answer — would
 * be the same a little later.
 */
const NO_ANSWER_REASONS: ReadonlySet<MovieMetadataErrorReason> = new Set([
  'unauthorized',
  'rate_limited',
  'upstream',
  'timeout',
  'unreachable',
]);
/** After as many in a row, a run over new movies leaves the rest to its retry. */
const MAX_FAILURES_IN_A_ROW = 3;

export interface MovieMetadataRefreshOptions {
  /**
   * ISO 3166-1 country whose release dates the run stores (#519), asked
   * for through the getMovie options — unset asks for none, and a provider
   * that does not track release dates ignores it. The job reads the
   * movies.release-date-country setting per run, so a settings change
   * applies to the next refresh without a restart.
   */
  releaseDateCountry?: string;
  /** Only the movies that have no details yet: a scan has just found them. */
  withoutDetails?: boolean;
}

export interface MovieMetadataRefreshSummary {
  moviesScanned: number;
  /** Provider answered for the movie (even when every value was null). */
  moviesRefreshed: number;
  /** Provider said the movie is gone, or the provider failed for it. */
  moviesFailed: number;
  /** Rows that received at least one provider value this run. */
  moviesUpdated: number;
  /** New movie_collections rows created this run. */
  collectionsCreated: number;
  /** Movies whose collection link changed to a provider-reported one. */
  moviesCollectionLinked: number;
  /** Why the provider could not tell about at least one movie; absent when it always could. */
  unansweredReason?: MovieMetadataErrorReason;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * TMDB release dates are YYYY-MM-DD strings (or null). Invalid dates are
 * treated as unknown — a wrong year on a movie row is worse than none.
 */
export function toReleaseYear(value: string | null): number | null {
  if (value === null || !DATE_ONLY.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip rejects calendar-invalid dates like 2026-02-30.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return Number(value.slice(0, 4));
}

export async function runMovieMetadataRefresh(
  store: MovieRefreshStore,
  provider: MovieMetadataProvider,
  options: MovieMetadataRefreshOptions = {},
): Promise<MovieMetadataRefreshSummary> {
  const summary: MovieMetadataRefreshSummary = {
    moviesScanned: 0,
    moviesRefreshed: 0,
    moviesFailed: 0,
    moviesUpdated: 0,
    collectionsCreated: 0,
    moviesCollectionLinked: 0,
  };

  const movies = await store.listIdentifiedMovies({
    withoutDetails: options.withoutDetails ?? false,
  });
  let failuresInARow = 0;
  for (const movie of movies) {
    if (options.withoutDetails === true && failuresInARow === MAX_FAILURES_IN_A_ROW) break;
    summary.moviesScanned += 1;
    try {
      // The release dates ride this one request (#519 review): the TMDB
      // client folds append_to_response=release_dates into the movie
      // lookup, so the sweep costs one request per movie per day.
      const meta = await provider.getMovie(movie.tmdbId, {
        releaseDateCountry: options.releaseDateCountry,
      });
      failuresInARow = 0;
      if (meta === null) {
        summary.moviesFailed += 1;
        continue;
      }
      // Write-through, never destructive: only non-null provider values
      // touch the row — same rule the TV refresh (#103) pins for episodes.
      const values: MovieMetadataValues = {};
      if (meta.overview !== null) values.overview = meta.overview;
      if (meta.posterUrl !== null) values.posterUrl = meta.posterUrl;
      // Wide artwork (#586): write-through like every other value here —
      // a null from the provider never erases a stored backdrop.
      if (meta.backdropPath !== null) values.backdropPath = meta.backdropPath;
      // Backfill-only once a file backs the row: its year (#144) wins.
      if (movie.year === null || !movie.hasFile) {
        const year = toReleaseYear(meta.releaseDate);
        if (year !== null && year !== movie.year) values.year = year;
      }
      // Release dates (#519): the configured country's cinema/digital/
      // physical dates from the same lookup. A successful run writes all
      // three, null included — a date TMDB withdrew is gone, and a country
      // change must not mix two countries' calendars. A provider that
      // reports no dates at all leaves the stored ones alone, and a failed
      // run keeps them too (the movie counts as failed above).
      const releaseDates = reportedReleaseDates(meta);
      if (releaseDates !== null) {
        Object.assign(values, releaseDates);
      }
      if (meta.collection !== null) {
        let collection = await store.findCollectionByTmdbId(meta.collection.tmdbId);
        if (collection === null) {
          collection = await store.createCollection({
            tmdbId: meta.collection.tmdbId,
            name: meta.collection.name,
          });
          summary.collectionsCreated += 1;
        }
        if (movie.collectionId !== collection.id) {
          values.collectionId = collection.id;
        }
      }
      if (
        Object.keys(values).length > 0 &&
        (await store.updateMovieMetadata(movie.id, movie.tmdbId, values))
      ) {
        summary.moviesUpdated += 1;
        if (values.collectionId !== undefined) summary.moviesCollectionLinked += 1;
      }
      summary.moviesRefreshed += 1;
    } catch (error) {
      // One movie's provider failure never aborts the sweep — the same
      // isolation pattern as the TV refresh and library-sync jobs.
      // Anything that isn't a provider failure is a bug; fail loudly.
      if (error instanceof MovieMetadataError) {
        summary.moviesFailed += 1;
        if (NO_ANSWER_REASONS.has(error.reason)) {
          summary.unansweredReason = error.reason;
          failuresInARow += 1;
        } else {
          failuresInARow = 0;
        }
        continue;
      }
      throw error;
    }
  }

  return summary;
}