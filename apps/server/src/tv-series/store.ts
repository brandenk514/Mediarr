import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  createTvRefreshStore,
  replaceSeriesTmdbId,
  tvEpisodeHasFile,
  type TvTmdbReplaceOutcome,
} from '@mediarr/module-tv';
import {
  forgetIdentification,
  isDownloading,
  type RemovalOutcome,
} from '../management/remove.js';
import { writeMonitored } from '../management/store.js';

/**
 * Persistence surface the series-admin service (issue #123) needs, so the
 * mutation logic is testable without a live Postgres — same pattern as
 * QualityProfileStore in quality-profiles/store.ts.
 */

export interface TvSeriesAdminRow {
  id: string;
  tmdbId: number | null;
  monitored: boolean;
}

export interface TvSeriesAdminStore {
  getSeries(id: string): Promise<TvSeriesAdminRow | null>;
  /** Writes the monitored flag; false when no such series exists. */
  setMonitored(id: string, monitored: boolean): Promise<boolean>;
  /**
   * Conflict-checked provider-id adoption — #107's store method reused
   * verbatim: returns false when another series already holds the id or
   * the row is no longer title-only.
   */
  adoptSeriesTmdbId(id: string, tmdbId: number): Promise<boolean>;
  /**
   * Explicit TMDB-id replacement (#131) in one transaction: the guarded
   * swap, the purge of file-less provider-created episodes, and the reset
   * of provider-managed series columns for re-backfill.
   */
  replaceTmdbId(
    id: string,
    oldTmdbId: number,
    newTmdbId: number,
  ): Promise<TvTmdbReplaceOutcome>;
  /**
   * Removes a series without files or a running download, with its episodes
   * and grab history (#521).
   */
  remove(id: string): Promise<RemovalOutcome>;
}

export function createTvSeriesAdminStore(db: MediarrDb): TvSeriesAdminStore {
  // Reuse #107's conflict-checked adoption (unique-index check plus the
  // tmdb_id-IS-NULL-guarded write) instead of re-deriving it: the manual
  // identify flow and the auto-matching sweep must never diverge on what
  // "adopt" means.
  const refreshStore = createTvRefreshStore(db);
  return {
    async getSeries(id) {
      const [row] = await db
        .select({
          id: schema.tvSeries.id,
          tmdbId: schema.tvSeries.tmdbId,
          monitored: schema.tvSeries.monitored,
        })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.id, id))
        .limit(1);
      return row ?? null;
    },

    setMonitored: (id, monitored) =>
      db.transaction(async (tx) => {
        if (!(await writeMonitored(tx, schema.tvSeries, id, monitored))) return false;
        if (monitored) {
          // Episodes that were added while the series was unmonitored are
          // unmonitored too. Specials always are (#297).
          await tx
            .update(schema.tvEpisodes)
            .set({ monitored: true })
            .where(
              and(
                eq(schema.tvEpisodes.monitored, false),
                inArray(
                  schema.tvEpisodes.seasonId,
                  tx
                    .select({ id: schema.tvSeasons.id })
                    .from(schema.tvSeasons)
                    .where(
                      and(eq(schema.tvSeasons.seriesId, id), ne(schema.tvSeasons.seasonNumber, 0)),
                    ),
                ),
              ),
            );
        }
        return true;
      }),

    adoptSeriesTmdbId(id, tmdbId) {
      return refreshStore.adoptSeriesTmdbId(id, tmdbId);
    },

    replaceTmdbId(id, oldTmdbId, newTmdbId) {
      return replaceSeriesTmdbId(db, id, oldTmdbId, newTmdbId);
    },

    remove: (id) =>
      db.transaction(async (tx) => {
        const { tvSeries, tvSeasons, tvEpisodes } = schema;
        // The locks hold off a new grab, a new episode and a file being
        // linked until this is done. What is read below is read after them.
        const [series] = await tx
          .select({ id: tvSeries.id })
          .from(tvSeries)
          .where(eq(tvSeries.id, id))
          .for('update');
        if (series === undefined) return 'not_found';
        await tx
          .select({ id: tvSeasons.id })
          .from(tvSeasons)
          .where(eq(tvSeasons.seriesId, id))
          .orderBy(asc(tvSeasons.id))
          .for('update');
        const ofSeries = inArray(
          tvEpisodes.seasonId,
          tx.select({ id: tvSeasons.id }).from(tvSeasons).where(eq(tvSeasons.seriesId, id)),
        );
        const episodes = await tx
          .select({ libraryFileId: tvEpisodes.libraryFileId })
          .from(tvEpisodes)
          .where(ofSeries)
          .orderBy(asc(tvEpisodes.id))
          .for('update');
        const [withFile] = await tx
          .select({ one: sql`1` })
          .from(tvEpisodes)
          .where(and(ofSeries, tvEpisodeHasFile()))
          .limit(1);
        if (withFile !== undefined) return 'has_file';
        if (await isDownloading(tx, { seriesId: id })) return 'download_running';
        await forgetIdentification(
          tx,
          episodes.map(({ libraryFileId }) => libraryFileId),
        );
        await tx.delete(tvSeries).where(eq(tvSeries.id, id));
        return 'removed';
      }),
  };
}
