import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { TvEpisodeQuality } from '@mediarr/shared';
import { replaceSeriesTmdbId } from '../series/replace-tmdb-id.js';

/**
 * Minimal persistence surface the TV import engine (issue #88) needs, so
 * attribution logic is testable without a live Postgres — same pattern as
 * LibraryStore in apps/server/src/libraries/store.ts.
 */

/** A synced episode item (media_items joined to a 'tv' media library). */
export interface TvImportItemRow {
  id: string;
  title: string;
  /** The item's add date (#638); null when the server reports none. */
  addedAt: Date | null;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

/**
 * A synced series item (media_items joined to a 'tv' media library).
 * Jellyfin reports the SERIES-level TMDB id here — an episode item's own
 * ProviderIds.Tmdb is its episode id, which is not the series id (issue
 * #278). Plex libraries currently sync no series items at all.
 */
export interface TvSeriesItemRow {
  id: string;
  title: string;
  details: Record<string, unknown> | null;
}

/** A tv_series row as the issue #278 repair pass reads it. */
export interface TvSeriesIdRow {
  id: string;
  title: string;
  tmdbId: number | null;
}

export interface TvSeriesRow {
  id: string;
}

export interface TvEpisodeWrite {
  seasonId: string;
  /** Text episode number: single ("5") — multi-episode files write one row per number. */
  episodeNumber: string;
  /** Null when the item's title isn't this episode's own: a stored title is kept. */
  title: string | null;
  mediaItemId: string;
  /** The linked item's add date (#638); null when the server reports none. */
  addedAt: Date | null;
  filePath: string;
  /** Graded filename quality (issue #110); null when no tokens parse. */
  quality: TvEpisodeQuality | null;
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

/** An episode row currently linked to a synced item. */
export interface TvEpisodeLinkRow {
  id: string;
  seasonId: string;
  episodeNumber: string;
  mediaItemId: string;
  filePath: string | null;
  libraryFileId: string | null;
}

export interface TvImportStore {
  /** Every episode item under libraries mapped to the 'tv' module. */
  listEpisodeItems(): Promise<TvImportItemRow[]>;
  /**
   * Every series item under the same libraries, in a stable order (issue
   * #278) — the only place the series-level TMDB id is reported; the
   * engine maps title → id from these, never from episode items' own ids.
   */
  listSeriesItems(): Promise<TvSeriesItemRow[]>;
  /** Every tv_series row — the issue #278 repair pass scans these. */
  listSeriesRows(): Promise<TvSeriesIdRow[]>;
  findSeriesByTmdbId(tmdbId: number): Promise<TvSeriesRow | null>;
  findSeriesByTitle(title: string): Promise<TvSeriesRow | null>;
  /**
   * Every series row with this exact title (#639 review): the import link
   * has to see whether a title is ambiguous — a file naming one of two
   * series that share a title is not certain, and the link leaves it
   * unidentified instead of guessing, the way movies and albums do.
   */
  listSeriesByTitle(title: string): Promise<TvSeriesRow[]>;
  /**
   * The one series that has these files of the media server already (#641): by
   * the same path, or by a library file that the path ends in, because the
   * server may have the folder mounted elsewhere. Null for none or several.
   */
  findSeriesByFiles(paths: readonly string[]): Promise<{ id: string; tmdbId: number | null } | null>;
  createSeries(row: { title: string; tmdbId: number | null }): Promise<TvSeriesRow>;
  /**
   * Swaps a series row's wrong TMDB id for the series-level one (issue #278
   * repair) and drops what the wrong match left behind: provider-managed
   * columns and file-less provider-created episodes. False when another row
   * holds the target id or the row no longer carries `wrongTmdbId`.
   */
  repairSeriesTmdbId(seriesId: string, wrongTmdbId: number, tmdbId: number): Promise<boolean>;
  findSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow | null>;
  createSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow>;
  /** Insert-or-update by (seasonId, episodeNumber); re-imports refresh the file link. */
  upsertEpisode(row: TvEpisodeWrite): Promise<void>;
  /**
   * Links a file an import just placed (#639): insert-or-refresh the file
   * slot by (seasonId, episodeNumber), like upsertEpisode — but for the
   * file, never touching title or mediaItemId, which stay the sync
   * engine's. The add date is set at the first link and never moved; a row
   * already pointing at this file is left alone, so a re-run changes
   * nothing — unless the re-download changed the row's path or grade
   * (#639 review): the same path lands on the same library_files row, and
   * the file link alone cannot tell the two imports apart. Resolves true
   * when THIS call wrote the link.
   */
  linkEpisodeFile(row: TvEpisodeFileLinkWrite): Promise<boolean>;
  /** Every episode row linked to a synced item. */
  listEpisodeLinks(): Promise<TvEpisodeLinkRow[]>;
  /**
   * Drops the file state of rows whose item no longer covers them; empty
   * input is a no-op. A row an import linked (#639) keeps its path, grade
   * and date — only its media-server link drops.
   */
  clearEpisodeFiles(episodeIds: string[]): Promise<void>;
  /**
   * For a row whose library file is the item's own file (#641): clears it, and
   * gives the file to the rows that the item covers now.
   */
  moveEpisodeFile(episodeId: string, mediaItemId: string): Promise<void>;
}

/** Keeps single statements well under the Postgres parameter limit. */
const CLEAR_BATCH_SIZE = 500;

/** The ends of a path that may be relative to a root folder; a bare file name says too little. */
function relativeEnds(path: string): string[] {
  const parts = path.split('/').filter((part) => part !== '');
  return parts.slice(0, -1).map((_, index) => parts.slice(index).join('/'));
}

export function createTvImportStore(db: MediarrDb): TvImportStore {
  return {
    async listEpisodeItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          addedAt: schema.mediaItems.addedAt,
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
        addedAt: row.addedAt,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async listSeriesItems() {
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
        .where(eq(schema.mediaItems.contentType, 'series'))
        // The engine takes the first item per title, so the order must not
        // change from run to run.
        .orderBy(asc(schema.mediaItems.id));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async listSeriesRows() {
      return db
        .select({
          id: schema.tvSeries.id,
          title: schema.tvSeries.title,
          tmdbId: schema.tvSeries.tmdbId,
        })
        .from(schema.tvSeries);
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

    async listSeriesByTitle(title) {
      return db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.title, title));
    },

    async findSeriesByFiles(paths) {
      const found = new Map<string, { id: string; tmdbId: number | null }>();
      for (let i = 0; i < paths.length; i += CLEAR_BATCH_SIZE) {
        const batch = paths.slice(i, i + CLEAR_BATCH_SIZE);
        const ends = batch.flatMap(relativeEnds);
        const rows = await db
          .selectDistinct({ id: schema.tvSeries.id, tmdbId: schema.tvSeries.tmdbId })
          .from(schema.tvEpisodes)
          .innerJoin(schema.tvSeasons, eq(schema.tvSeasons.id, schema.tvEpisodes.seasonId))
          .innerJoin(schema.tvSeries, eq(schema.tvSeries.id, schema.tvSeasons.seriesId))
          .leftJoin(schema.libraryFiles, eq(schema.libraryFiles.id, schema.tvEpisodes.libraryFileId))
          .where(
            or(
              inArray(schema.tvEpisodes.filePath, batch),
              ends.length === 0 ? undefined : inArray(schema.libraryFiles.path, ends),
            ),
          );
        for (const row of rows) found.set(row.id, row);
      }
      const [only, ...others] = found.values();
      return only === undefined || others.length > 0 ? null : only;
    },

    async createSeries(row) {
      const [created] = await db.insert(schema.tvSeries).values(row).returning({ id: schema.tvSeries.id });
      if (!created) {
        throw new Error('TV series insert returned no row');
      }
      return created;
    },

    async repairSeriesTmdbId(seriesId, wrongTmdbId, tmdbId) {
      const outcome = await replaceSeriesTmdbId(db, seriesId, wrongTmdbId, tmdbId);
      return outcome.status === 'replaced';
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

    async upsertEpisode(row) {
      await db
        .insert(schema.tvEpisodes)
        .values({
          seasonId: row.seasonId,
          episodeNumber: row.episodeNumber,
          title: row.title,
          mediaItemId: row.mediaItemId,
          // The link and its add date are the item's current facts — they
          // always refresh (#638), like the path and the grade.
          addedAt: row.addedAt,
          filePath: row.filePath,
          quality: row.quality,
        })
        .onConflictDoUpdate({
          target: [schema.tvEpisodes.seasonId, schema.tvEpisodes.episodeNumber],
          set: {
            ...(row.title === null ? {} : { title: row.title }),
            mediaItemId: row.mediaItemId,
            addedAt: row.addedAt,
            filePath: row.filePath,
            quality: row.quality,
          },
          // A row an import linked (#639): the sync refreshes the file slot
          // only while the row carries no library file — the linked row's
          // path, grade and date belong to the file. The statement below
          // moves the media-server link of a linked row and nothing else.
          setWhere: isNull(schema.tvEpisodes.libraryFileId),
        });
      // The sync still owns the media-server link of a linked row (#639
      // review): an item that is replaced re-links, while the file's path,
      // grade and date stay the import's.
      await db
        .update(schema.tvEpisodes)
        .set({
          ...(row.title === null ? {} : { title: row.title }),
          mediaItemId: row.mediaItemId,
        })
        .where(
          and(
            eq(schema.tvEpisodes.seasonId, row.seasonId),
            eq(schema.tvEpisodes.episodeNumber, row.episodeNumber),
            isNotNull(schema.tvEpisodes.libraryFileId),
          ),
        );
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

    async listEpisodeLinks() {
      const rows = await db
        .select({
          id: schema.tvEpisodes.id,
          seasonId: schema.tvEpisodes.seasonId,
          episodeNumber: schema.tvEpisodes.episodeNumber,
          mediaItemId: schema.tvEpisodes.mediaItemId,
          filePath: schema.tvEpisodes.filePath,
          libraryFileId: schema.tvEpisodes.libraryFileId,
        })
        .from(schema.tvEpisodes)
        .where(isNotNull(schema.tvEpisodes.mediaItemId));
      // isNotNull is a SQL filter, not a TS narrowing.
      return rows.filter((row): row is TvEpisodeLinkRow => row.mediaItemId !== null);
    },

    async clearEpisodeFiles(episodeIds) {
      for (let i = 0; i < episodeIds.length; i += CLEAR_BATCH_SIZE) {
        const batch = episodeIds.slice(i, i + CLEAR_BATCH_SIZE);
        // A row an import linked (#639): the stale item is the sync's to
        // drop and the file is the library's to keep — the row loses its
        // media-server link and keeps its path, grade and date, so the
        // episode stays counted while its file is on disk.
        await db
          .update(schema.tvEpisodes)
          .set({ mediaItemId: null })
          .where(
            and(inArray(schema.tvEpisodes.id, batch), isNotNull(schema.tvEpisodes.libraryFileId)),
          );
        await db
          .update(schema.tvEpisodes)
          .set({ mediaItemId: null, addedAt: null, filePath: null, quality: null })
          .where(
            and(inArray(schema.tvEpisodes.id, batch), isNull(schema.tvEpisodes.libraryFileId)),
          );
      }
    },

    async moveEpisodeFile(episodeId, mediaItemId) {
      const { tvEpisodes } = schema;
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ libraryFileId: tvEpisodes.libraryFileId, filePath: tvEpisodes.filePath })
          .from(tvEpisodes)
          .where(and(eq(tvEpisodes.id, episodeId), eq(tvEpisodes.mediaItemId, mediaItemId)))
          .for('update');
        if (row === undefined) return;
        await tx
          .update(tvEpisodes)
          .set({ mediaItemId: null, addedAt: null, filePath: null, quality: null, libraryFileId: null })
          .where(eq(tvEpisodes.id, episodeId));
        await tx
          .update(tvEpisodes)
          .set(row)
          .where(and(eq(tvEpisodes.mediaItemId, mediaItemId), isNull(tvEpisodes.libraryFileId)));
      });
    },
  };
}
