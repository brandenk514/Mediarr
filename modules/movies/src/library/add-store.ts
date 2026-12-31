import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The write surface the add-movie flow needs (M16 slice D1, issue #218):
 * the MCP add_movie tool tracks a provider item that no media-server sync
 * or import has ever seen, so the movie row is created here instead. Kept
 * interface-first so the service logic is testable without a live
 * Postgres — same pattern as MovieRefreshStore (#36).
 */

/**
 * The columns an added movie row carries: the provider key, the display
 * title and the provider-sourced display values. The collection link is
 * resolved by the caller — the add service reuses the refresh store's
 * lookup — and is null for stand-alone movies.
 */
export interface MovieTrackedInsert {
  /** Whether Mediarr looks for it, which it does unless this says otherwise (#645). */
  monitored?: boolean | undefined;
  /** The id for the new row; a random one without it. */
  id?: string;
  tmdbId: number;
  /** The provider's title — the wanted sweep matches releases against it. */
  title: string;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  /** Bare TMDB backdrop image path (#586); null when TMDB reports none. */
  backdropPath: string | null;
  collectionId: string | null;
  /**
   * The release-date country's cinema/digital/physical dates (#519), so an
   * added movie counts as released from its dates instead of waiting for
   * the next daily refresh; null when the provider reports none.
   */
  theatricalReleaseDate: string | null;
  digitalReleaseDate: string | null;
  physicalReleaseDate: string | null;
}

export interface MovieAddStore {
  /**
   * The tracked movie holding a provider id, if any — the idempotency
   * lookup the add flow answers `created: false` from.
   */
  findByTmdbId(tmdbId: number): Promise<{ id: string } | null>;
  /**
   * Inserts a provider-tracked, monitored movie with no file backing.
   * Null when another row already holds the id: the unique index on
   * tmdb_id makes a concurrent add a no-op, never a constraint crash.
   * The quality profile and path stay at their schema defaults (null →
   * the module default profile; a home is assigned when files arrive).
   */
  insertTracked(row: MovieTrackedInsert): Promise<{ id: string } | null>;
}

export function createMovieAddStore(db: MediarrDb): MovieAddStore {
  return {
    async findByTmdbId(tmdbId) {
      const [row] = await db
        .select({ id: schema.movies.id })
        .from(schema.movies)
        .where(eq(schema.movies.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async insertTracked(row) {
      const [created] = await db
        .insert(schema.movies)
        .values({
          id: row.id,
          tmdbId: row.tmdbId,
          title: row.title,
          year: row.year,
          overview: row.overview,
          posterUrl: row.posterUrl,
          backdropPath: row.backdropPath,
          collectionId: row.collectionId,
          theatricalReleaseDate: row.theatricalReleaseDate,
          digitalReleaseDate: row.digitalReleaseDate,
          physicalReleaseDate: row.physicalReleaseDate,
          monitored: row.monitored ?? true,
        })
        .onConflictDoNothing({ target: schema.movies.tmdbId })
        .returning({ id: schema.movies.id });
      return created ?? null;
    },
  };
}