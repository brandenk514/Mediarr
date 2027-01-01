import { and, eq, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { TvEpisodeQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the TV import and identification need, so
 * attribution logic is testable without a live Postgres.
 */

export interface TvSeriesRow {
  id: string;
}

/**
 * The file slot of an imported download (#639): what the link step writes
 * when a placed file resolves to tracked episodes. The add date is the
 * import moment, and it only lands while the row carries no date.
 */
export interface TvEpisodeFileLinkWrite {
  seasonId: string;
  /** Text episode number: multi-episode files write one row per number. */
  episodeNumber: string;
  /** The placed path inside the root folder. */
  filePath: string;
  /** Graded from the release name (#639); null when no tokens parse. */
  quality: TvEpisodeQuality | null;
  /** The library_files row of the placed file. */
  libraryFileId: string;
  addedAt: Date;
}

export interface TvImportStore {
  findSeriesByTmdbId(tmdbId: number): Promise<TvSeriesRow | null>;
  /**
   * Every series row with this exact title (#639 review): the import link
   * has to see whether a title is ambiguous — a file naming one of two
   * series that share a title is not certain, and the link leaves it
   * unidentified instead of guessing, the way movies and albums do.
   */
  listSeriesByTitle(title: string): Promise<TvSeriesRow[]>;
  findSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow | null>;
  createSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow>;
  /**
   * Links a file an import just placed (#639): insert-or-refresh the file
   * slot by (seasonId, episodeNumber), like upsertEpisode — but for the
   * file, never touching the title. The add date is set at the first link and never moved; a row
   * already pointing at this file is left alone, so a re-run changes
   * nothing — unless the re-download changed the row's path or grade
   * (#639 review): the same path lands on the same library_files row, and
   * the file link alone cannot tell the two imports apart. Resolves true
   * when THIS call wrote the link.
   */
  linkEpisodeFile(row: TvEpisodeFileLinkWrite): Promise<boolean>;
}

export function createTvImportStore(db: MediarrDb): TvImportStore {
  return {

    async findSeriesByTmdbId(tmdbId) {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async listSeriesByTitle(title) {
      return db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.title, title));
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
        // The metadata refresh may create the same season at this moment.
        .onConflictDoNothing({
          target: [schema.tvSeasons.seriesId, schema.tvSeasons.seasonNumber],
        })
        .returning({ id: schema.tvSeasons.id });
      const season = created ?? (await this.findSeason(seriesId, seasonNumber));
      if (season === null) {
        throw new Error('TV season insert returned no row');
      }
      return season;
    },

    async linkEpisodeFile(row) {
      // The graded JSON text as the comparison parameter; an ungraded
      // write rides as SQL NULL, so an ungraded row stays a no-op.
      const qualityParam = row.quality === null ? null : JSON.stringify(row.quality);
      const written = await db
        .insert(schema.tvEpisodes)
        .values({
          seasonId: row.seasonId,
          episodeNumber: row.episodeNumber,
          addedAt: row.addedAt,
          filePath: row.filePath,
          quality: row.quality,
          libraryFileId: row.libraryFileId,
        })
        .onConflictDoUpdate({
          target: [schema.tvEpisodes.seasonId, schema.tvEpisodes.episodeNumber],
          set: {
            // The date is set at the first link and never moved (#639).
            // The driver takes the bound date as an ISO string (postgres-js).
            addedAt: sql`coalesce(${schema.tvEpisodes.addedAt}, ${row.addedAt.toISOString()}::timestamptz)`,
            filePath: row.filePath,
            quality: row.quality,
            libraryFileId: row.libraryFileId,
          },
          // A re-run finds the row already pointing at this file — but a
          // re-download of the same path lands on the same library_files
          // row (#639 review), and the file link alone cannot tell the two
          // imports apart: the write also fires while the row's path or
          // grade differs, so the re-downloaded file's grade replaces the
          // old one.
          setWhere: or(
            sql`${schema.tvEpisodes.libraryFileId} is distinct from ${row.libraryFileId}`,
            sql`${schema.tvEpisodes.filePath} is distinct from ${row.filePath}`,
            sql`${schema.tvEpisodes.quality} is distinct from ${qualityParam}`,
          ),
        })
        .returning({ id: schema.tvEpisodes.id });
      return written.length > 0;
    },
  };
}
