import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The write surface the add-series flow needs (M16 slice D1, issue #218):
 * the MCP add_series tool tracks a provider item that no media-server sync
 * or import has ever seen, so the series row is created here instead. Kept
 * interface-first so the service logic is testable without a live Postgres
 * — same pattern as TvRefreshStore (#103).
 */

/** The columns an added series row carries: the provider key + display title. */
export interface TvTrackedSeriesInsert {
  tmdbId: number;
  /** The tracked display title — the provider's, or the agent's override. */
  title: string;
}

export interface TvAddStore {
  /**
   * The tracked series holding a provider id, if any — the idempotency
   * lookup the add flow answers `created: false` from.
   */
  findByTmdbId(tmdbId: number): Promise<{ id: string } | null>;
  /**
   * Inserts a provider-tracked, monitored series with no file backing.
   * Null when another row already holds the id: the unique index on
   * tmdb_id makes a concurrent add a no-op, never a constraint crash.
   * Everything else stays at its schema default — the quality profile is
   * null (the module default applies), the path null until a home is
   * assigned, and the refresh the add flow runs backfills the metadata.
   */
  insertTracked(row: TvTrackedSeriesInsert): Promise<{ id: string } | null>;
}

export function createTvAddStore(db: MediarrDb): TvAddStore {
  return {
    async findByTmdbId(tmdbId) {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async insertTracked(row) {
      const [created] = await db
        .insert(schema.tvSeries)
        .values({ tmdbId: row.tmdbId, title: row.title, monitored: true })
        .onConflictDoNothing({ target: schema.tvSeries.tmdbId })
        .returning({ id: schema.tvSeries.id });
      return created ?? null;
    },
  };
}