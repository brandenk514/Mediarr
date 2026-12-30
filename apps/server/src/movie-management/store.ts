import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { libraryFileGone, movieHasFile, type ReportedReleaseDates } from '@mediarr/module-movies';
import {
  forgetIdentification,
  isDownloading,
  type RemovalOutcome,
  type Transaction,
} from '../management/remove.js';
import { writeMonitored } from '../management/store.js';

/**
 * Persistence surface the movie-management service (issue #38) needs, so
 * the mutation logic is testable without a live Postgres — same pattern as
 * TvSeriesAdminStore in tv-series/store.ts.
 */

export interface MovieAdminRow {
  id: string;
  tmdbId: number | null;
  monitored: boolean;
}

/**
 * Outcome of a guarded TMDB-id write (#38): `set` means the new id is
 * stored, `conflict` means another movie holds it, `stale` means the
 * movie's match changed between the read and the transaction.
 */
export type MovieTmdbSetOutcome =
  | { status: 'set' }
  | { status: 'conflict' }
  | { status: 'stale' };

/** What a re-match stores about the new movie along with its id (#519). */
export interface MovieMatchMetadata {
  year: number | null;
  /** Null when the provider does not track release dates. */
  releaseDates: ReportedReleaseDates | null;
}

export interface MovieAdminStore {
  getMovie(id: string): Promise<MovieAdminRow | null>;
  /** Writes the monitored flag; false when no such movie exists. */
  setMonitored(id: string, monitored: boolean): Promise<boolean>;
  /**
   * Conflict-checked provider-id write (#38). `previousTmdbId` guards the
   * write: a concurrent re-match between the service's read and this call
   * declines it (`stale`) instead of being clobbered. Re-matching to a
   * DIFFERENT movie also replaces the old match's provider-managed data
   * (#358): the year and release dates come from `match`, in the same write
   * as the id, because a row without either counts as released (#519) and
   * would be auto-searched until the next refresh. Null `match` (no
   * provider) clears them. The collection is always cleared; the next
   * refresh links the new one. A first-time adoption (previousTmdbId null)
   * ignores `match` and keeps the file-owned year (#144).
   */
  setTmdbId(
    id: string,
    tmdbId: number,
    previousTmdbId: number | null,
    match: MovieMatchMetadata | null,
  ): Promise<MovieTmdbSetOutcome>;
  /** Removes a movie without files or a running download, with its grab history (#521). */
  remove(id: string): Promise<RemovalOutcome>;
}

/** See `MovieAdminStore.remove`; for a removal that is part of something larger (#343). */
export async function removeMovie(tx: Transaction, id: string): Promise<RemovalOutcome> {
  const { movies, movieVersions } = schema;
  // The lock holds off a new grab and a file being linked until this is
  // done. What is read below is read after it.
  const [movie] = await tx
    .select({ libraryFileId: movies.libraryFileId })
    .from(movies)
    .where(eq(movies.id, id))
    .for('update');
  if (movie === undefined) return 'not_found';
  const versions = await tx
    .select({
      fileId: movieVersions.libraryFileId,
      isGone: libraryFileGone(movieVersions.libraryFileId),
    })
    .from(movieVersions)
    .where(eq(movieVersions.movieId, id));
  const [withFile] = await tx
    .select({ one: sql`1` })
    .from(movies)
    .where(and(eq(movies.id, id), movieHasFile()));
  if (withFile !== undefined || versions.some(({ isGone }) => !isGone)) return 'has_file';
  if (await isDownloading(tx, { movieId: id })) return 'download_running';
  await forgetIdentification(tx, [
    movie.libraryFileId,
    ...versions.map(({ fileId }) => fileId),
  ]);
  await tx.delete(movies).where(eq(movies.id, id));
  return 'removed';
}

export function createMovieManagementStore(db: MediarrDb): MovieAdminStore {
  return {
    async getMovie(id) {
      const [row] = await db
        .select({
          id: schema.movies.id,
          tmdbId: schema.movies.tmdbId,
          monitored: schema.movies.monitored,
        })
        .from(schema.movies)
        .where(eq(schema.movies.id, id))
        .limit(1);
      return row ?? null;
    },

    setMonitored: (id, monitored) => writeMonitored(db, schema.movies, id, monitored),

    async setTmdbId(id, tmdbId, previousTmdbId, match) {
      return db.transaction(async (tx) => {
        // Conflict pre-check: the unique index on tmdb_id is the hard
        // guarantee; this select turns the common case into a clean result
        // instead of a constraint violation.
        const [conflict] = await tx
          .select({ id: schema.movies.id })
          .from(schema.movies)
          .where(and(eq(schema.movies.tmdbId, tmdbId), ne(schema.movies.id, id)))
          .limit(1);
        if (conflict !== undefined) {
          return { status: 'conflict' };
        }

        // A re-match onto a DIFFERENT movie must not carry the old match's
        // provider-managed data onto the new one (#358): the year and
        // release dates are replaced by the new match's, the collection is
        // cleared for the next refresh to link. Overview and poster are
        // write-through and harmless, so they stay. A first-time adoption
        // (previousTmdbId null) keeps the file-owned year (#144); an
        // unchanged id never reaches this write (the service no-ops it).
        const reMatched = previousTmdbId !== null && previousTmdbId !== tmdbId;
        const guard =
          previousTmdbId === null
            ? isNull(schema.movies.tmdbId)
            : eq(schema.movies.tmdbId, previousTmdbId);
        const values = reMatched
          ? {
              tmdbId,
              collectionId: null,
              year: match?.year ?? null,
              theatricalReleaseDate: match?.releaseDates?.theatricalReleaseDate ?? null,
              digitalReleaseDate: match?.releaseDates?.digitalReleaseDate ?? null,
              physicalReleaseDate: match?.releaseDates?.physicalReleaseDate ?? null,
            }
          : { tmdbId };
        const [updated] = await tx
          .update(schema.movies)
          .set(values)
          .where(and(eq(schema.movies.id, id), guard))
          .returning({ id: schema.movies.id });
        return updated === undefined ? { status: 'stale' } : { status: 'set' };
      });
    },

    remove: (id) => db.transaction((tx) => removeMovie(tx, id)),
  };
}
