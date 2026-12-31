import type { LibraryFileState, RootFolderModule } from '@mediarr/shared';
import { linkImportedEpisodeFile, type TvImportStore } from '@mediarr/module-tv';
import { linkImportedMovieFile, type MovieImportStore } from '@mediarr/module-movies';
import {
  linkImportedMusicFile,
  type MusicImportStore,
  type MusicPathOptions,
} from '@mediarr/module-music';
import { linkImportedBookFile, type BooksImportStore } from '@mediarr/module-books';
import type { Logger } from '../lib/logger.js';
import type { LibraryScanStore } from '../library-scan/store.js';
import {
  attributeBookFile,
  attributeMovieFile,
  attributeMusicFile,
  attributeTvFile,
  type BookGrabScope,
  type MusicGrabScope,
} from './attribution.js';
import { errnoCode, type FsOps } from './fsops.js';

/**
 * The link step of the download import (#639): what happens to a placed
 * file AFTER it landed. Every file the pipeline places — or finds already
 * in place on a re-run — is recorded in `library_files` with the scanner's
 * own facts, so the next scan recognizes it and adds it not a second time,
 * and is then linked to the movie, episodes, track or edition it names.
 * The library shows the import's work right away, without a media server.
 *
 * The linking rules live in the modules (linkImported*File): each applies
 * its engine's certainty rules to the same inputs the placement used — the
 * attribution re-parses here exactly like planTarget did — minus the
 * create. Nothing tracked matching the file, or a tie the year cannot
 * break, leaves it recorded as `unidentified` with its reason: #645 is
 * where those surface, and identification from the file's name and tags
 * (#640-#643) is what settles them.
 *
 * Best-effort by design: the placement is the import's outcome, and the
 * link is derived state. A failed record or link is logged and left to the
 * scanner's row and the later identification slices — it never fails the
 * import, and a re-run repairs it (the module writes are guarded so a
 * re-run that changed neither the file nor its grade leaves the row
 * alone — #639 review).
 */

export type PlacementLinkLogger = Pick<Logger, 'warn'>;

export interface PlacementLinkDeps {
  fsOps: FsOps;
  /** The module import stores: the rows a placed file links to (#639). */
  linkStores: {
    tv: TvImportStore;
    movies: MovieImportStore;
    music: MusicImportStore;
    books: BooksImportStore;
  };
  /** The library_files recording of placed files (#639). */
  libraryFiles: Pick<LibraryScanStore, 'recordPlaced' | 'setPlacedState'>;
  /**
   * Queues a scan of a folder the import placed files in, so the scanner
   * sees the import's work at once. The trigger's own dedupe collapses the
   * per-file calls into one job (#637).
   */
  scanFolder: (rootFolderId: string, folder: string) => Promise<string>;
  /**
   * Tells the folder watcher that the import itself wrote these paths (#647):
   * its events stay out of the watcher, so the placement does not start a
   * second scan of the folder it landed in — the scan above is the one.
   * Await it before writing to the path: the watcher reads what is there
   * before the write, and must not read the write itself instead.
   */
  noteOwnWrite?: (path: string) => Promise<void>;
}

/** One placed file, as the link step reads it. Mirrors what planTarget saw. */
export interface PlacedFileLinkInput {
  /** The absolute path the file landed at, inside the root folder. */
  placedPath: string;
  /**
   * The client-reported release path — what attribution reads for the video
   * modules and music, and the only place the quality tokens exist: the
   * placed name renders without them.
   */
  releasePath: string;
  /** What attribution reads: the torrent's own folder for books (#280). */
  attributionPath: string;
  /** How to read a music path — the options the placement passed. */
  musicPath?: MusicPathOptions;
}

/** One torrent's link context: the module, the root folder, and the ids the grab recorded. */
export interface PlacedFileContext {
  moduleId: RootFolderModule;
  rootFolderId: string;
  rootPath: string;
  /** The scopes the placement used (#280); null = the name parse stands alone. */
  musicScope: MusicGrabScope | null;
  bookScope: BookGrabScope | null;
  /**
   * The rows the grab recorded (#29) — non-null means the row exists (the
   * links are set-null). The album and book ids only ride when their scope
   * lookup proved the row, exactly like the placement's authority rule.
   */
  seriesId: string | null;
  movieId: string | null;
  albumId: string | null;
  bookId: string | null;
  /**
   * The title of the grabbed release, when the download is one video: it says
   * the quality that the file's own name may lack (#595).
   */
  releaseTitle: string | null;
}

/**
 * What became of one placed file. `failed` is the step's own fault (the
 * file could not be stat'ed, or a write went away) — logged, never fatal.
 */
export type PlacedFileOutcome = Extract<LibraryFileState, 'identified' | 'unidentified'> | 'failed';

/**
 * Records and links every file of one torrent, then asks for scans of the
 * folders they landed in. A file's failure never stops the others.
 *
 * Answers how many files' record-or-link step failed (#639): the pipeline
 * turns that into a retryable verdict, because a failed link must have a
 * way to try again — the next sweep re-runs the torrent and the
 * duplicate-skip path re-links what is in place.
 */
export async function linkPlacedFiles(
  deps: PlacementLinkDeps,
  context: PlacedFileContext,
  files: readonly PlacedFileLinkInput[],
  logger: PlacementLinkLogger,
): Promise<number> {
  // The watcher is told what the import wrote before anything else (#647):
  // its events stay out of the watcher, so the placement does not start a
  // second scan of the folder it landed in. The scans below are the ones.
  for (const file of files) {
    await deps.noteOwnWrite?.(file.placedPath);
  }
  let failed = 0;
  for (const file of files) {
    const outcome = await linkPlacedFile(deps, context, file, logger);
    if (outcome === 'failed') {
      failed += 1;
    }
  }
  // The folder scans come last: the rows above are recorded by then, so a
  // scan of the folder recognizes them and adds nothing. Best-effort like
  // the rest — a queue that does not answer costs timing, never outcome.
  const directories = new Set(
    files.map((file) => file.placedPath.slice(0, file.placedPath.lastIndexOf('/'))),
  );
  for (const directory of directories) {
    const prefix = `${context.rootPath}/`;
    if (!directory.startsWith(prefix)) {
      continue;
    }
    // The folder itself counts as the import's write too: the watch that
    // saw it appear must not scan it a second time (#647).
    await deps.noteOwnWrite?.(directory);
    try {
      await deps.scanFolder(context.rootFolderId, directory.slice(prefix.length));
    } catch {
      logger.warn({ rootFolderId: context.rootFolderId }, 'Placed folder scan trigger failed');
    }
  }
  return failed;
}

async function linkPlacedFile(
  deps: PlacementLinkDeps,
  context: PlacedFileContext,
  file: PlacedFileLinkInput,
  logger: PlacementLinkLogger,
): Promise<PlacedFileOutcome> {
  try {
    const facts = await deps.fsOps.facts(file.placedPath);
    if (facts === null) {
      // Gone between placement and recording — nothing to record, and the
      // import's own verdicts already say what landed.
      logger.warn(
        { rootFolderId: context.rootFolderId },
        'Placed file vanished before it could be recorded',
      );
      return 'failed';
    }
    const prefix = `${context.rootPath}/`;
    if (!file.placedPath.startsWith(prefix)) {
      // Can't happen: the placement builds every target under the root.
      logger.warn({ rootFolderId: context.rootFolderId }, 'Placed file outside its root folder');
      return 'failed';
    }
    const seenAt = new Date();
    const fileId = await deps.libraryFiles.recordPlaced(
      {
        rootFolderId: context.rootFolderId,
        module: context.moduleId,
        path: file.placedPath.slice(prefix.length),
        ...facts,
      },
      seenAt,
    );
    const linked = await linkToModuleRow(deps, context, file, fileId);
    await deps.libraryFiles.setPlacedState(fileId, linked ? 'identified' : 'unidentified', linked ? null : 'no_tracked_match');
    return linked ? 'identified' : 'unidentified';
  } catch (error) {
    // The placement is the outcome; the link is derived state. A failed
    // record or link is logged — the scanner's row and the identification
    // slices (#640-#643, #645) are the fallback, and a re-run repairs.
    logger.warn(
      { rootFolderId: context.rootFolderId, code: errnoCode(error) ?? 'internal_error' },
      'Placed file recording or linking failed',
    );
    return 'failed';
  }
}

/**
 * The per-module link: attribution re-parses with the inputs the placement
 * used — the same pure functions, so the identity the file was placed under
 * is the identity it links as — and the module applies its certainty rules.
 */
async function linkToModuleRow(
  deps: PlacementLinkDeps,
  context: PlacedFileContext,
  file: PlacedFileLinkInput,
  libraryFileId: string,
): Promise<boolean> {
  switch (context.moduleId) {
    case 'tv': {
      const attribution = attributeTvFile(file.attributionPath);
      if (attribution.kind !== 'parsed') {
        return false;
      }
      return linkImportedEpisodeFile(deps.linkStores.tv, {
        libraryFileId,
        filePath: file.placedPath,
        releasePath: file.releasePath,
        releaseTitle: context.releaseTitle,
        seriesTitle: attribution.seriesTitle,
        seasonNumber: attribution.seasonNumber,
        episodes: attribution.episodes,
        seriesId: context.seriesId,
      });
    }
    case 'movies': {
      const attribution = attributeMovieFile(file.attributionPath);
      if (attribution.kind !== 'parsed') {
        return false;
      }
      return linkImportedMovieFile(deps.linkStores.movies, {
        libraryFileId,
        filePath: file.placedPath,
        releasePath: file.releasePath,
        releaseTitle: context.releaseTitle,
        title: attribution.title,
        year: attribution.year,
        movieId: context.movieId,
      });
    }
    case 'music': {
      const attribution = attributeMusicFile(
        file.attributionPath,
        context.musicScope,
        file.musicPath,
      );
      if (attribution.kind !== 'parsed') {
        return false;
      }
      return linkImportedMusicFile(deps.linkStores.music, {
        libraryFileId,
        filePath: file.placedPath,
        releasePath: file.releasePath,
        artist: attribution.artist,
        album: attribution.album,
        albumYear: attribution.albumYear,
        discNumber: attribution.discNumber,
        trackNumber: attribution.trackNumber,
        title: attribution.title,
        albumId: context.albumId,
      });
    }
    case 'books': {
      const attribution = attributeBookFile(file.attributionPath, context.bookScope);
      if (attribution.kind !== 'parsed') {
        return false;
      }
      return linkImportedBookFile(deps.linkStores.books, {
        libraryFileId,
        filePath: file.placedPath,
        releasePath: file.releasePath,
        author: attribution.author,
        title: attribution.title,
        bookYear: attribution.bookYear,
        bookId: context.bookId,
      });
    }
    case 'audiobooks':
      // An audiobook download fails with module_not_supported before any
      // placement (#403, until #415): no placed audiobook file reaches
      // this link, and a call here links nothing.
      return false;
  }
}