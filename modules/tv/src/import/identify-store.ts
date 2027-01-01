import { and, eq, gte, isNull, lt, or, sql } from 'drizzle-orm';
import { hasOldFile, schema, type MediarrDb } from '@mediarr/db';
import type { TvEpisodeQuality } from '@mediarr/shared';
import { parseEpisodeQuality } from '../calendar/store.js';
import { libraryFileGone } from '../library/has-file.js';
import { createTvRefreshStore } from '../metadata/refresh-store.js';
import { createTvImportStore, type TvEpisodeFileLinkWrite } from './store.js';

/** What identifying TV files reads and writes (M25, issue #641). */

export interface TvIdentifySeriesRow {
  id: string;
  title: string;
  tmdbId: number | null;
  firstAiredAt: Date | null;
}

export interface TvIdentifyEpisodeRow {
  seasonNumber: number;
  episodeNumber: string;
  airDate: Date | null;
  /** Whether the metadata provider knows the episode, or only a file names it. */
  known: boolean;
}

/** An episode with the file it has now. */
export interface TvEpisodeFileRow {
  seriesId: string;
  seasonId: string;
  seasonNumber: number;
  episodeNumber: string;
  libraryFileId: string | null;
  /** Two scans did not find the linked file (#637). */
  gone: boolean;
  /** When the linked file was first found; null without one. */
  fileFirstSeenAt: Date | null;
  filePath: string | null;
  /** That file is one of an older library, not matched to the media folders yet. */
  hasOldFile: boolean;
  quality: TvEpisodeQuality | null;
}

export interface TvIdentifyStore {
  /**
   * The episodes that have this file: linked to it, or, without any link, with
   * its absolute path.
   */
  episodesOfFile(file: { fileId: string; absolutePath: string }): Promise<TvEpisodeFileRow[]>;
  /**
   * The files with a series in a folder and the folders in it, or directly in
   * the root folder for null. The paths are relative to the root folder. When no
   * file is linked yet, the paths of the rows without a link count,
   * wherever the folder was mounted, if the root folder has the same file and no other one does:
   * two root folders can have folders of one name.
   */
  filesInFolder(place: {
    rootFolderId: string;
    folder: string | null;
  }): Promise<{ seriesId: string; path: string }[]>;
  listSeries(): Promise<TvIdentifySeriesRow[]>;
  /** False when another series has the id, or this one has one by now. */
  adoptTmdbId(seriesId: string, tmdbId: number): Promise<boolean>;
  /** Answers the series that has the id already, if another job was first. */
  createSeries(row: {
    title: string;
    tmdbId: number | null;
    firstAiredAt: Date | null;
  }): Promise<{ id: string }>;
  listEpisodes(seriesId: string): Promise<TvIdentifyEpisodeRow[]>;
  findOrCreateSeason(seriesId: string, seasonNumber: number): Promise<{ id: string }>;
  findEpisode(seasonId: string, episodeNumber: string): Promise<TvEpisodeFileRow | null>;
  linkEpisodeFile(row: TvEpisodeFileLinkWrite): Promise<void>;
}

const { libraryFiles, tvEpisodes, tvSeasons, tvSeries } = schema;

const FILE_ROW = {
  seriesId: tvSeasons.seriesId,
  seasonId: tvEpisodes.seasonId,
  seasonNumber: tvSeasons.seasonNumber,
  episodeNumber: tvEpisodes.episodeNumber,
  libraryFileId: tvEpisodes.libraryFileId,
  hasOldFile: hasOldFile('tv', tvEpisodes),
  gone: libraryFileGone(tvEpisodes.libraryFileId),
  fileFirstSeenAt: libraryFiles.firstSeenAt,
  filePath: tvEpisodes.filePath,
  quality: tvEpisodes.quality,
};

export function createTvIdentifyStore(db: MediarrDb): TvIdentifyStore {
  const imports = createTvImportStore(db);
  const refresh = createTvRefreshStore(db);
  const toFileRow = (row: Omit<TvEpisodeFileRow, 'quality'> & { quality: unknown }) => ({
    ...row,
    quality: parseEpisodeQuality(row.quality),
  });
  return {
    async episodesOfFile({ fileId, absolutePath }) {
      const rows = await db
        .select(FILE_ROW)
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .leftJoin(libraryFiles, eq(libraryFiles.id, tvEpisodes.libraryFileId))
        .where(
          or(
            eq(tvEpisodes.libraryFileId, fileId),
            and(isNull(tvEpisodes.libraryFileId), eq(tvEpisodes.filePath, absolutePath)),
          ),
        );
      return rows.map(toFileRow);
    },

    async filesInFolder({ rootFolderId, folder }) {
      const linked = await db
        .selectDistinct({ seriesId: tvSeasons.seriesId, path: libraryFiles.path })
        .from(tvEpisodes)
        .innerJoin(libraryFiles, eq(libraryFiles.id, tvEpisodes.libraryFileId))
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(
          and(
            eq(libraryFiles.rootFolderId, rootFolderId),
            folder === null
              ? sql`strpos(${libraryFiles.path}, '/') = 0`
              : // '0' is the character after '/'.
                and(gte(libraryFiles.path, `${folder}/`), lt(libraryFiles.path, `${folder}0`)),
          ),
        );
      if (linked.length > 0 || folder === null) return linked;
      const inFolder = sql`strpos(${tvEpisodes.filePath}, ${`/${folder}/`})`;
      const path = sql<string>`substr(${tvEpisodes.filePath}, ${inFolder} + 1)`;
      return db
        .selectDistinct({ seriesId: tvSeasons.seriesId, path })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(
          and(
            isNull(tvEpisodes.libraryFileId),
            sql`${inFolder} > 0`,
            sql`exists (
              select 1 from library_files lf join root_folders rf on rf.id = lf.root_folder_id
              where lf.root_folder_id = ${rootFolderId} and lf.path = ${path}
                and (
                  ${tvEpisodes.filePath} = rf.path || '/' || lf.path
                  or not exists (
                    select 1 from library_files twin
                    where twin.path = lf.path and twin.root_folder_id <> lf.root_folder_id
                  )
                )
            )`,
          ),
        );
    },

    listSeries: () =>
      db
        .select({
          id: tvSeries.id,
          title: tvSeries.title,
          tmdbId: tvSeries.tmdbId,
          firstAiredAt: tvSeries.firstAiredAt,
        })
        .from(tvSeries),

    adoptTmdbId: (seriesId, tmdbId) => refresh.adoptSeriesTmdbId(seriesId, tmdbId),

    async createSeries(row) {
      const [created] = await db
        .insert(tvSeries)
        .values(row)
        .onConflictDoNothing({ target: tvSeries.tmdbId })
        .returning({ id: tvSeries.id });
      const series =
        created ?? (row.tmdbId === null ? null : await imports.findSeriesByTmdbId(row.tmdbId));
      if (series === null) throw new Error('TV series insert returned no row');
      return series;
    },

    listEpisodes: (seriesId) =>
      db
        .select({
          seasonNumber: tvSeasons.seasonNumber,
          episodeNumber: tvEpisodes.episodeNumber,
          airDate: tvEpisodes.airDate,
          known: sql<boolean>`(${tvEpisodes.providerCreated} or ${tvEpisodes.airDate} is not null)`,
        })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(eq(tvSeasons.seriesId, seriesId)),

    async findOrCreateSeason(seriesId, seasonNumber) {
      return (
        (await imports.findSeason(seriesId, seasonNumber)) ??
        (await imports.createSeason(seriesId, seasonNumber))
      );
    },

    async findEpisode(seasonId, episodeNumber) {
      const [row] = await db
        .select(FILE_ROW)
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .leftJoin(libraryFiles, eq(libraryFiles.id, tvEpisodes.libraryFileId))
        .where(and(eq(tvEpisodes.seasonId, seasonId), eq(tvEpisodes.episodeNumber, episodeNumber)))
        .limit(1);
      return row === undefined ? null : toFileRow(row);
    },

    async linkEpisodeFile(row) {
      await imports.linkEpisodeFile(row);
    },
  };
}
