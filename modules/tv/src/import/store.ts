import { and, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { TvEpisodeQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the TV import engine (issue #88) needs, so
 * attribution logic is testable without a live Postgres — same pattern as
 * LibraryStore in apps/server/src/libraries/store.ts.
 */

/** A synced episode item (media_items joined to a 'tv' media library). */
export interface TvImportItemRow {
  id: string;
  title: string;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

export interface TvSeriesRow {
  id: string;
}

export interface TvEpisodeWrite {
  seasonId: string;
  /** Text episode number: single ("5") — multi-episode files write one row per number. */
  episodeNumber: string;
  title: string | null;
  mediaItemId: string;
  filePath: string;
  /** Graded filename quality (issue #110); null when no tokens parse. */
  quality: TvEpisodeQuality | null;
}

export interface TvImportStore {
  /** Every episode item under libraries mapped to the 'tv' module. */
  listEpisodeItems(): Promise<TvImportItemRow[]>;
  findSeriesByTmdbId(tmdbId: number): Promise<TvSeriesRow | null>;
  findSeriesByTitle(title: string): Promise<TvSeriesRow | null>;
  createSeries(row: { title: string; tmdbId: number | null }): Promise<TvSeriesRow>;
  findSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow | null>;
  createSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow>;
  /** Insert-or-update by (seasonId, episodeNumber); re-imports refresh the file link. */
  upsertEpisode(row: TvEpisodeWrite): Promise<void>;
}

export function createTvImportStore(db: MediarrDb): TvImportStore {
  return {
    async listEpisodeItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'tv'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'episode'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async findSeriesByTmdbId(tmdbId) {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async findSeriesByTitle(title) {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.title, title))
        .limit(1);
      return row ?? null;
    },

    async createSeries(row) {
      const [created] = await db.insert(schema.tvSeries).values(row).returning({ id: schema.tvSeries.id });
      if (!created) {
        throw new Error('TV series insert returned no row');
      }
      return created;
    },

    async findSeason(seriesId, seasonNumber) {
      const [row] = await db
        .select({ id: schema.tvSeasons.id })
        .from(schema.tvSeasons)
        .where(
          and(
            eq(schema.tvSeasons.seriesId, seriesId),
            eq(schema.tvSeasons.seasonNumber, seasonNumber),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    async createSeason(seriesId, seasonNumber) {
      const [created] = await db
        .insert(schema.tvSeasons)
        .values({ seriesId, seasonNumber })
        .returning({ id: schema.tvSeasons.id });
      if (!created) {
        throw new Error('TV season insert returned no row');
      }
      return created;
    },

    async upsertEpisode(row) {
      await db
        .insert(schema.tvEpisodes)
        .values({
          seasonId: row.seasonId,
          episodeNumber: row.episodeNumber,
          title: row.title,
          mediaItemId: row.mediaItemId,
          filePath: row.filePath,
          quality: row.quality,
        })
        .onConflictDoUpdate({
          target: [schema.tvEpisodes.seasonId, schema.tvEpisodes.episodeNumber],
          set: {
            title: row.title,
            mediaItemId: row.mediaItemId,
            filePath: row.filePath,
            quality: row.quality,
          },
        });
    },
  };
}