import { baseStem } from '@mediarr/module-movies';
import type { MovieNfoFacts } from '@mediarr/module-movies';
import { MediaFileError, type MediaFileAccess } from '../media-files/access.js';
import type { PendingFileRow } from './store.js';
import { hasNfoFacts, MAX_NFO_BYTES, parseNfo } from './nfo.js';

/**
 * Reads the sidecar NFO of a file (#640). The file's own NFO first —
 * `<stem>.nfo` beside the media file — and the folder's `movie.nfo` when
 * there is none that says anything. A file that cannot be read (absent, not
 * readable, or the folder did not answer) has no NFO as far as
 * identification is concerned; it goes on with what its name says. The read
 * goes through the one gate of the process, so a dead network drive cannot
 * use up libuv's threads (issue #604).
 */
export type ReadNfo = (file: PendingFileRow) => Promise<MovieNfoFacts | null>;

export function createNfoReader({ access }: { access: MediaFileAccess }): ReadNfo {
  return async (file) => {
    const cut = file.path.lastIndexOf('/');
    const dir = cut === -1 ? '' : file.path.slice(0, cut);
    const stem = baseStem(file.path);
    // The file's own NFO first; the folder's `movie.nfo` is the fallback
    // KODI, Emby and Jellyfin libraries write beside a folder of movies.
    const names = dir === '' ? [`${stem}.nfo`, 'movie.nfo'] : [`${dir}/${stem}.nfo`, `${dir}/movie.nfo`];
    for (const name of names) {
      const facts = await readOne(`${file.rootPath}/${name}`);
      // An NFO that parsed but says nothing (#640): the next candidate may.
      if (facts !== null && hasNfoFacts(facts)) return facts;
    }
    return null;
  };

  async function readOne(storedPath: string): Promise<MovieNfoFacts | null> {
    let opened;
    try {
      opened = await access.open(storedPath);
    } catch (error) {
      if (error instanceof MediaFileError) return null;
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