import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { PlaybackNextEpisodeDto, PlaybackTitleType } from '@mediarr/shared';
import { FILE_COLUMNS, type FileToRead } from '../library-details/store.js';
import { canPlayFile, EPISODE, EPISODE_ORDER, EPISODE_TEXT } from '../progress/store.js';

const { libraryFiles, movies, musicTracks, rootFolders, tvEpisodes, tvSeasons } = schema;

export interface PlaybackFile extends FileToRead {
  /** Two scans did not find it (issue #637). */
  gone: boolean;
}

export interface PlaybackStore {
  /**
   * The files of a title; null when there is no such title. For now a title has
   * one file at most: #640 adds other versions.
   */
  files(type: PlaybackTitleType, id: string): Promise<PlaybackFile[] | null>;
  /** What to play after an episode (issue #612); null when there is no such episode. */
  nextEpisode(id: string): Promise<PlaybackNextEpisodeDto | null>;
}

const TABLES = { episode: tvEpisodes, movie: movies, track: musicTracks };

export function createPlaybackStore(db: MediarrDb): PlaybackStore {
  return {
    async files(type, id) {
      const title = TABLES[type]; // eslint-disable-line security/detect-object-injection -- one of our own three names
      const rows = await db
        .select({ file: FILE_COLUMNS, goneAt: libraryFiles.goneAt })
        .from(title)
        .leftJoin(libraryFiles, eq(libraryFiles.id, title.libraryFileId))
        .leftJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .where(eq(title.id, id));
      if (rows.length === 0) return null;
      return rows.flatMap(({ file, goneAt }) => {
        const { id: fileId, rootPath, path, size, modifiedAt, inode, device } = file;
        if (
          fileId === null ||
          rootPath === null ||
          path === null ||
          size === null ||
          modifiedAt === null ||
          inode === null ||
          device === null
        ) {
          return [];
        }
        return [
          { id: fileId, rootPath, path, size, modifiedAt, inode, device, gone: goneAt !== null },
        ];
      });
    },

    async nextEpisode(id) {
      const place = sql`(${tvSeasons.seasonNumber}, ${EPISODE_ORDER}, ${EPISODE_TEXT})`;
      const [current] = await db
        .select({
          seriesId: tvSeasons.seriesId,
          seasonNumber: tvSeasons.seasonNumber,
          order: sql<number>`${EPISODE_ORDER}`,
          text: tvEpisodes.episodeNumber,
          libraryFileId: tvEpisodes.libraryFileId,
        })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(eq(tvEpisodes.id, id));
      if (current === undefined) return null;
      const none = { episode: null, skipped: 0 };
      const { seriesId, seasonNumber, order, text, libraryFileId } = current;
      if (seasonNumber === 0) return none;

      const later = db
        .select({
          ...EPISODE,
          canPlay: canPlayFile(tvEpisodes).as('can_play'),
          position: sql<number>`(row_number() over (order by ${place}))::int`.as('position'),
        })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(
          and(
            eq(tvSeasons.seriesId, seriesId),
            gt(place, sql`(${seasonNumber}::int, ${order}::int, ${text}::text collate "C")`),
            // One file can hold several episodes, which have then been played too.
            libraryFileId === null
              ? undefined
              : sql`${tvEpisodes.libraryFileId} is distinct from ${libraryFileId}`,
          ),
        )
        .as('later');
      const [next] = await db
        .select()
        .from(later)
        .where(eq(later.canPlay, true))
        .orderBy(asc(later.position))
        .limit(1);
      if (next === undefined) return none;
      const { position, ...episode } = next;
      // Every one before the first that can play cannot.
      return { episode, skipped: position - 1 };
    },
  };
}
