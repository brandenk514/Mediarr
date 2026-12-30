import {
  baseStem,
  foldTitle,
  isDiscFileName,
  parseMovieTitle,
  parseMovieYear,
} from '@mediarr/module-movies';
import type { MovieNfoFacts } from '@mediarr/module-movies';
import type { TvLibraryFile, TvSeriesNfo } from '@mediarr/module-tv';
import { MediaFileError, type MediaFileAccess, type MediaFileErrorCode } from '../media-files/access.js';
import type { Logger } from '../lib/logger.js';
import type { LibraryIdentifyStore, PendingFileRow } from './store.js';
import { titleFolderOf } from './names.js';
import { hasNfoFacts, MAX_NFO_BYTES, parseNfo, parseSeriesNfo } from './nfo.js';

/**
 * Reads the sidecar NFO of a file (#640). The file's own NFO first —
 * `<stem>.nfo` beside the media file — and the folder's `movie.nfo` when
 * there is none that says anything. A file that cannot be read because it
 * is absent or not readable has no NFO as far as identification is
 * concerned; it goes on with what its name says. The reads go through the
 * one gate of the process, so a dead network drive cannot use up libuv's
 * threads (issue #604).
 *
 * The folder's `movie.nfo` speaks for the file it names, not for every
 * file in the folder (#687 review): a folder that holds several different
 * titles cannot have one `movie.nfo` answer for all of them, so a file
 * whose own name claims a DIFFERENT title goes on without an NFO and is
 * identified by its own claims. The only file of a folder is spoken for
 * whatever it is called, unless its name has another year: names are cut
 * short or made up, and an NFO may be in another language.
 *
 * An NFO that cannot be read RIGHT NOW is not "no NFO" (#687 review): a
 * folder that does not answer, is busy, or an I/O error throws, and the
 * run's per-file handling leaves the file waiting for the next run —
 * otherwise a slow network drive leads to a match by name that is never
 * corrected.
 */
export type ReadNfo = (file: PendingFileRow) => Promise<MovieNfoFacts | null>;

/**
 * The read errors that mean "not now", never "no NFO" (#687 review): the
 * folder did not answer, the folder is busy, or the read itself failed —
 * all of them may succeed on the next run, and identifying the file by its
 * name meanwhile would never be corrected. The rest (absent, not a file,
 * not readable, outside the root) mean the file simply has no NFO. Exported
 * (#643): the book reader waits on the same codes for the same reason.
 */
export const WAITING_READ_CODES: ReadonlySet<MediaFileErrorCode> = new Set([
  'folder_unresponsive',
  'folder_busy',
  'file_io_error',
]);

export function createNfoReader({
  access,
  store,
  logger,
}: {
  access: MediaFileAccess;
  store: Pick<LibraryIdentifyStore, 'isAloneInFolder'>;
  logger: Pick<Logger, 'warn'>;
}): ReadNfo {
  return async (file) => {
    const cut = file.path.lastIndexOf('/');
    const dir = cut === -1 ? '' : file.path.slice(0, cut);
    const stem = baseStem(file.path);
    // The file's own NFO first; the folder's `movie.nfo` is the fallback
    // KODI, Emby and Jellyfin libraries write beside a folder of movies.
    const ownName = dir === '' ? `${stem}.nfo` : `${dir}/${stem}.nfo`;
    const own = await readOne(file, ownName);
    // An NFO that parsed but says nothing (#640): the next candidate may.
    if (own !== null && hasNfoFacts(own)) return own;
    const titleFolder = titleFolderOf(file.path);
    const folder = await readOne(
      file,
      titleFolder === '' ? 'movie.nfo' : `${titleFolder}/movie.nfo`,
    );
    // The movie.nfo answers for the file it names (#687 review): one it
    // cannot answer for is no NFO at all, and the file goes on with its
    // own claims.
    if (
      folder !== null &&
      hasNfoFacts(folder) &&
      (hasSameTitle(folder, file.path) ||
        (hasNoOtherYear(folder, file.path) && (await store.isAloneInFolder(file))))
    ) {
      return folder;
    }
    return null;
  };

  async function readOne(file: PendingFileRow, path: string): Promise<MovieNfoFacts | null> {
    const text = await readText({ access, logger }, file, path);
    return text === null ? null : parseNfo(text);
  }
}

/** Reads the `tvshow.nfo` of a series folder (#641). It speaks for every file in the folder. */
export function createSeriesNfoReader(deps: {
  access: MediaFileAccess;
  logger: Pick<Logger, 'warn'>;
}): (file: TvLibraryFile, folder: string) => Promise<TvSeriesNfo | null> {
  return async (file, folder) => {
    const text = await readText(deps, file, `${folder}/tvshow.nfo`);
    const facts = text === null ? null : parseSeriesNfo(text);
    return facts !== null && (hasNfoFacts(facts) || facts.tvdbId !== null) ? facts : null;
  };
}

/** The content of an NFO; null when there is none. Throws when it cannot be read right now. */
async function readText(
  { access, logger }: { access: MediaFileAccess; logger: Pick<Logger, 'warn'> },
  file: { id: string; rootPath: string },
  path: string,
): Promise<string | null> {
  let opened;
  try {
    opened = await access.open(`${file.rootPath}/${path}`);
  } catch (error) {
    if (error instanceof MediaFileError) {
      if (WAITING_READ_CODES.has(error.code)) {
        // The folder did not answer, is busy, or the read failed: the
        // file waits for the next run (#687 review) — the run's per-file
        // handling keeps its state.
        throw error;
      }
      return null;
    }
    throw error;
  }
  try {
    // The size cap is the contract of nfo.ts: reading a larger file whole
    // would defeat it.
    if (opened.size > MAX_NFO_BYTES) {
      logger.warn({ libraryFileId: file.id, size: opened.size }, 'NFO file is too large to read');
      return null;
    }
    const buffer = Buffer.alloc(opened.size);
    const read = await opened.read(buffer, 0);
    return buffer.subarray(0, read).toString('utf8');
  } finally {
    // Not waited for: on a drive that went offline it takes until the drive
    // is back, and would hold up the run and the shutdown with it.
    void opened.close().catch(() => undefined);
  }
}

/** Whether the years of the NFO and the file's name agree, as far as both have one. */
function hasNoOtherYear(facts: MovieNfoFacts, filePath: string): boolean {
  const year = parseMovieYear(filePath);
  // One apart is the same movie, as in the clear-match rule (#640).
  return year === null || facts.year === null || Math.abs(year - facts.year) <= 1;
}

/**
 * Whether the file's own name claims no DIFFERENT title than the folder's
 * `movie.nfo` (#687 review point 3). A name that parses to no title, or is
 * one that every disc has, claims nothing, so the NFO speaks for it; an NFO
 * without a title has nothing to conflict with — its ids and year still
 * belong to the folder's movie, which a single-movie folder holds. The
 * comparison folds both sides the way identification matches titles, so
 * "Heat.1995" and an NFO titled "Heat" are the same claim, and a folder
 * that holds several different titles lets each file go by its own name.
 */
function hasSameTitle(facts: MovieNfoFacts, filePath: string): boolean {
  const nfoTitle = facts.title === null ? '' : foldTitle(facts.title);
  if (nfoTitle === '') {
    return true;
  }
  const fileTitle = isDiscFileName(filePath) ? null : parseMovieTitle(filePath);
  if (fileTitle === null) {
    return true;
  }
  const folded = foldTitle(fileTitle);
  return folded === '' || folded === nfoTitle;
}