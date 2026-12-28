import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { PlaybackTitleType } from '@mediarr/shared';
import { FILE_COLUMNS, type FileToRead } from '../library-details/store.js';

const { libraryFiles, movies, musicTracks, rootFolders, tvEpisodes } = schema;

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
  };
}
