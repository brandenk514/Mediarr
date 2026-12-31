import { basename } from 'node:path/posix';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { parseBookQuality } from '@mediarr/module-books';
import { parseMovieQuality } from '@mediarr/module-movies';
import { albumFolderOf, parseMusicQuality } from '@mediarr/module-music';
import { parseQuality, seriesUnitOf } from '@mediarr/module-tv';
import type { RootFolderModule, TitleFile, TitleFilesQuery } from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import { parseSeriesIds, titleFolderOf } from '../library-identify/names.js';
import type { LibraryScanTrigger } from '../library-scan/jobs.js';

const { bookEditions, libraryFiles, movies, movieVersions, musicTracks, rootFolders } = schema;
const { tvEpisodes, tvSeasons } = schema;

export interface TitleFiles {
  /** Every file of the title, also the versions that nothing plays, by path. */
  list(title: TitleFilesQuery): Promise<TitleFile[]>;
  /** Looks for changes in the folders of the title, and nowhere else. */
  scan(title: TitleFilesQuery): Promise<void>;
}

const QUALITY_OF = {
  movies: parseMovieQuality,
  tv: parseQuality,
  music: parseMusicQuality,
  books: parseBookQuality,
};

/** The folder that a scan of the title looks at; empty for a file that has none of its own. */
function folderOf(module: RootFolderModule, path: string): string {
  if (module === 'tv') return seriesUnitOf(path, parseSeriesIds).folder ?? titleFolderOf(path);
  return module === 'music' ? albumFolderOf(path) : titleFolderOf(path);
}

export function createTitleFiles({
  db,
  trigger,
}: {
  db: MediarrDb;
  trigger: Pick<LibraryScanTrigger, 'scan' | 'scanFolder'>;
}): TitleFiles {
  /** The files that play as the title, or as a part of it. */
  function playing({ module, titleId }: TitleFilesQuery) {
    switch (module) {
      case 'movies':
        return db.select({ id: movies.libraryFileId }).from(movies).where(eq(movies.id, titleId));
      case 'tv':
        return db
          .select({ id: tvEpisodes.libraryFileId })
          .from(tvEpisodes)
          .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
          .where(eq(tvSeasons.seriesId, titleId));
      case 'music':
        return db
          .select({ id: musicTracks.libraryFileId })
          .from(musicTracks)
          .where(eq(musicTracks.albumId, titleId));
      case 'books':
        return db
          .select({ id: bookEditions.libraryFileId })
          .from(bookEditions)
          .where(eq(bookEditions.bookId, titleId));
    }
  }

  async function filesOf(title: TitleFilesQuery) {
    const isPlaying = inArray(libraryFiles.id, playing(title));
    return db
      .select({
        id: libraryFiles.id,
        rootFolderId: libraryFiles.rootFolderId,
        rootPath: rootFolders.path,
        path: libraryFiles.path,
        size: libraryFiles.size,
        state: libraryFiles.state,
        missingSince: libraryFiles.missingSince,
        plays: sql<boolean>`${isPlaying}`,
      })
      .from(libraryFiles)
      .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
      .where(
        and(
          eq(libraryFiles.module, title.module),
          isNull(libraryFiles.goneAt),
          or(
            isPlaying,
            and(
              eq(libraryFiles.titleId, title.titleId),
              inArray(libraryFiles.state, ['identified', 'unidentified']),
            ),
            title.module === 'movies'
              ? inArray(
                  libraryFiles.id,
                  db
                    .select({ id: movieVersions.libraryFileId })
                    .from(movieVersions)
                    .where(eq(movieVersions.movieId, title.titleId)),
                )
              : undefined,
          ),
        ),
      )
      .orderBy(asc(rootFolders.path), asc(libraryFiles.path));
  }

  return {
    async list(title) {
      const files = await filesOf(title);
      const role = ({ plays, state }: (typeof files)[number]): TitleFile['role'] => {
        if (state === 'unidentified') return 'no_episode';
        if (!plays) return 'other';
        // Of a movie, one of several plays. A series or an album plays all of
        // them, so only those that it leaves out are marked.
        return title.module === 'movies' && files.length > 1 ? 'default' : null;
      };
      return files.map((file) => ({
        id: file.id,
        name: basename(file.path),
        path: `${file.rootPath}/${file.path}`,
        size: file.size,
        quality: QUALITY_OF[title.module](file.path),
        role: role(file),
        isMissing: file.missingSince !== null,
      }));
    },

    async scan(title) {
      const files = await filesOf(title);
      if (files.length === 0) throw new CodedError(409, 'no_files');
      const folders = new Map(
        files.map(({ rootFolderId, path }) => {
          const folder = folderOf(title.module, path);
          return [`${rootFolderId}/${folder}`, { rootFolderId, folder }];
        }),
      );
      for (const { rootFolderId, folder } of folders.values()) {
        // A file that lies in the media folder itself has no folder but that one.
        if (folder === '') await trigger.scan(rootFolderId);
        else await trigger.scanFolder(rootFolderId, folder);
      }
    },
  };
}
