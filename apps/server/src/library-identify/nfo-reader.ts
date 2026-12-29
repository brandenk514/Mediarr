import { baseStem, foldTitle, parseMovieTitle } from '@mediarr/module-movies';
import type { MovieNfoFacts } from '@mediarr/module-movies';
import { MediaFileError, type MediaFileAccess, type MediaFileErrorCode } from '../media-files/access.js';
import type { PendingFileRow } from './store.js';
import { hasNfoFacts, MAX_NFO_BYTES, parseNfo } from './nfo.js';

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
 * identified by its own claims. A file whose name parses to no title
 * claims nothing, and an NFO without a title has nothing to conflict
 * with — both are spoken for.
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
 * not readable, outside the root) mean the file simply has no NFO.
 */
const WAITING_READ_CODES: ReadonlySet<MediaFileErrorCode> = new Set([
  'folder_unresponsive',
  'folder_busy',
  'file_io_error',
]);

export function createNfoReader({ access }: { access: MediaFileAccess }): ReadNfo {
  return async (file) => {
    const cut = file.path.lastIndexOf('/');
    const dir = cut === -1 ? '' : file.path.slice(0, cut);
    const stem = baseStem(file.path);
    // The file's own NFO first; the folder's `movie.nfo` is the fallback
    // KODI, Emby and Jellyfin libraries write beside a folder of movies.
    const ownName = dir === '' ? `${stem}.nfo` : `${dir}/${stem}.nfo`;
    const own = await readOne(`${file.rootPath}/${ownName}`);
    // An NFO that parsed but says nothing (#640): the next candidate may.
    if (own !== null && hasNfoFacts(own)) return own;
    const folderName = dir === '' ? 'movie.nfo' : `${dir}/movie.nfo`;
    const folder = await readOne(`${file.rootPath}/${folderName}`);
    // The movie.nfo answers for the file it names (#687 review): one it
    // cannot answer for is no NFO at all, and the file goes on with its
    // own claims.
    if (folder !== null && hasNfoFacts(folder) && speaksForFile(folder, file.path)) {
      return folder;
    }
    return null;
  };

  async function readOne(storedPath: string): Promise<MovieNfoFacts | null> {
    let opened;
    try {
      opened = await access.open(storedPath);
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
      // The size cap is the contract of nfo.ts: anything larger is not a tag
      // file, and reading it whole would defeat the cap.
      if (opened.size > MAX_NFO_BYTES) return null;
      const buffer = Buffer.alloc(opened.size);
      const read = await opened.read(buffer, 0);
      return parseNfo(buffer.subarray(0, read).toString('utf8'));
    } finally {
      await opened.close();
    }
  }
}

/**
 * Whether the folder's `movie.nfo` may speak for this file (#687 review
 * point 3): the file's own name claims no DIFFERENT title. A name that
 * parses to no title claims nothing, so the NFO speaks for it; an NFO
 * without a title has nothing to conflict with — its ids and year still
 * belong to the folder's movie, which a single-movie folder holds. The
 * comparison folds both sides the way identification matches titles, so
 * "Heat.1995" and an NFO titled "Heat" are the same claim, and a folder
 * that holds several different titles lets each file go by its own name.
 */
function speaksForFile(facts: MovieNfoFacts, filePath: string): boolean {
  const nfoTitle = facts.title === null ? '' : foldTitle(facts.title);
  if (nfoTitle === '') {
    return true;
  }
  const fileTitle = parseMovieTitle(filePath);
  if (fileTitle === null) {
    return true;
  }
  const folded = foldTitle(fileTitle);
  return folded === '' || folded === nfoTitle;
}