import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { hasFile, libraryFileGone } from '../library/has-file.js';

/**
 * Minimal persistence surface the movie metadata-refresh engine (issue
 * #36) needs, so the sweep logic is testable without a live Postgres —
 * same pattern as TvRefreshStore (#103).
 */

/** A movie row the refresh sweep can work with: provider key + mutable columns. */
export interface MovieRefreshRow {
  id: string;
  /** Non-null by construction — the store lists identified movies only. */
  tmdbId: number;
  year: number | null;
  collectionId: string | null;
  /** Whether a library file backs the row; without one the year is the provider's. */
  hasFile: boolean;
}

/** A movie_collections row as the engine needs it. */
export interface MovieCollectionRefRow {
  id: string;
  tmdbId: number;
  name: string;
}

/** The provider-sourced columns a run may write; absent keys stay untouched. */
export interface MovieMetadataValues {
  overview?: string;
  posterUrl?: string;
  /** Bare TMDB backdrop image path (#586). */
  backdropPath?: string;
  year?: number;
  /**
   * Cinema/digital/physical release dates (#519); YYYY-MM-DD, or null when
   * the provider withdrew them — a successful run writes all three, null
   * included, so a postponed movie is not searched on its old date and a
   * country change never mixes two countries' calendars.
   */
  theatricalReleaseDate?: string | null;
  digitalReleaseDate?: string | null;
  physicalReleaseDate?: string | null;
  collectionId?: string;
}

export interface MovieRefreshStore {
  /**
   * Every movie with a provider id, in title order; with `withoutDetails`
   * only those that have no description and no picture yet.
   */
  listIdentifiedMovies(options?: { withoutDetails?: boolean }): Promise<MovieRefreshRow[]>;
  findCollectionByTmdbId(tmdbId: number): Promise<MovieCollectionRefRow | null>;
  /**
   * Creates a collection, or answers the existing row when another run
   * created it first: two movies of one franchise can be added together.
   */
  createCollection(row: { tmdbId: number; name: string }): Promise<MovieCollectionRefRow>;
  /**
   * Writes metadata fetched for `tmdbId`. False — without writing — when the
   * movie no longer carries that id: a re-match during a refresh run must
   * not get the old match's year and release dates (#519).
   */
  updateMovieMetadata(
    movieId: string,
    tmdbId: number,
    values: MovieMetadataValues,
  ): Promise<boolean>;
}

export function createMovieRefreshStore(db: MediarrDb): MovieRefreshStore {
  return {
    async listIdentifiedMovies({ withoutDetails = false } = {}) {
      const rows = await db
        .select({
          id: schema.movies.id,
          tmdbId: schema.movies.tmdbId,
          year: schema.movies.year,
          collectionId: schema.movies.collectionId,
          mediaItemId: schema.movies.mediaItemId,
          filePath: schema.movies.filePath,
          // The gone mark of the row's library file (#639 review): the
          // JS form of the rule answers it from the fetched row.
          libraryFileGone: libraryFileGone(schema.movies.libraryFileId),
        })
        .from(schema.movies)
        .where(
          and(
            isNotNull(schema.movies.tmdbId),
            ...(withoutDetails
              ? [
                  isNull(schema.movies.overview),
                  isNull(schema.movies.posterUrl),
                  isNull(schema.movies.backdropPath),
                ]
              : []),
          ),
        )
        .orderBy(schema.movies.title);
      // The isNotNull filter can't narrow the Drizzle row type; the JS
      // filter both enforces it and gives TS the non-null tmdbId.
      return rows
        .filter((row) => row.tmdbId !== null)
        .map((row) => ({
          id: row.id,
          tmdbId: row.tmdbId as number,
          year: row.year,
          collectionId: row.collectionId,
          hasFile: hasFile(row),
        }));
    },

    async findCollectionByTmdbId(tmdbId) {
      const [row] = await db
        .select({
          id: schema.movieCollections.id,
          tmdbId: schema.movieCollections.tmdbId,
          name: schema.movieCollections.name,
        })
        .from(schema.movieCollections)
        .where(eq(schema.movieCollections.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async createCollection(row) {
      const [created] = await db
        .insert(schema.movieCollections)
        .values({ tmdbId: row.tmdbId, name: row.name })
        .onConflictDoNothing({ target: schema.movieCollections.tmdbId })
        .returning({
          id: schema.movieCollections.id,
          tmdbId: schema.movieCollections.tmdbId,
          name: schema.movieCollections.name,
        });
      if (created) {
        return created;
      }
      const existing = await this.findCollectionByTmdbId(row.tmdbId);
      if (existing === null) {
        throw new Error('Collection insert conflicted with no existing row');
      }
      return existing;
    },

    async updateMovieMetadata(movieId, tmdbId, values) {
      const [updated] = await db
        .update(schema.movies)
        .set(values)
        .where(and(eq(schema.movies.id, movieId), eq(schema.movies.tmdbId, tmdbId)))
        .returning({ id: schema.movies.id });
      return updated !== undefined;
    },
  };
}