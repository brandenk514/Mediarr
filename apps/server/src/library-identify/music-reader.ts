import type { MusicFileTags } from '@mediarr/module-music';
import type { AudioTags } from '../library-details/details.js';
import type { FileReader } from '../library-details/reader.js';
import { MAY_PASS } from '../library-details/store.js';
import { MediaFileError } from '../media-files/access.js';
import type { PendingFileRow } from './store.js';

/**
 * Reads what a music file's tags say about it (M25, issue #642) — through
 * the library-details probe (#605), which already reads every file once
 * into `library_file_details`: the file reader answers the stored details,
 * or reads the file now when they are absent or an error, so
 * identification never runs ahead of the probe and never re-reads a file
 * the background job has already read. The tags are the file's own (the
 * ripper's, Picard's); the folder structure fills what they miss — that
 * merge is the identify rules' (#642), and this reader only hands them the
 * facts, in the module's own tag shape.
 *
 * A probe error splits the way the details store's retry does: the codes
 * a later attempt may pass (a permission that was fixed, a disk that
 * answers now) throw, and the file waits for the next run — identifying it
 * by its path now would never be corrected (#687 review's rule, the NFO
 * and book readers' own). The permanent ones (a file that is not audio,
 * damage beyond reading) leave the file tagless and the path speaks for
 * it, as it does for every format without a reader.
 */
export interface MusicReadResult {
  /** The file's tags, when one was read; null when the file has none. */
  tags: MusicFileTags | null;
}

export type ReadMusic = (file: PendingFileRow) => Promise<MusicReadResult>;

export function createMusicReader({
  fileReader,
}: {
  fileReader: Pick<FileReader, 'details'>;
}): ReadMusic {
  return async (row) => {
    const result = await fileReader.details(row.id);
    if (result === null) {
      // The file row is gone: it was listed moments ago — a removal raced
      // the run. No tags; the path speaks, and the next run sees the file
      // gone too.
      return { tags: null };
    }
    if ('error' in result) {
      if (MAY_PASS.includes(result.error)) {
        throw new MediaFileError('file_not_readable');
      }
      // Damaged, or no audio in it: the tags will not come, and the path
      // speaks for the file.
      return { tags: null };
    }
    return { tags: toTags(result.details.tags) };
  };
}

/**
 * The module's tag shape from the probe's (#642): the fields the rules
 * read. The probe already trims, caps and nulls the empties; a NUL is
 * stripped here as well — Postgres text and jsonb reject one, and a dirty
 * tag must not stop the scan (the acceptance criterion's "wrong encodings
 * and long values", at the one place the reader owns).
 */
function toTags(tags: AudioTags | null): MusicFileTags | null {
  if (tags === null) {
    return null;
  }
  return {
    title: tagValue(tags.title),
    artist: tagValue(tags.artist),
    album: tagValue(tags.album),
    albumArtist: tagValue(tags.albumArtist),
    date: tagValue(tags.date),
    track: tags.track,
    disc: tags.disc,
    compilation: tags.compilation,
    musicBrainz: {
      releaseGroup: tagValue(tags.musicBrainz.releaseGroup),
      artists: tags.musicBrainz.artists.map(tagValue).filter(isTagged),
      albumArtists: tags.musicBrainz.albumArtists.map(tagValue).filter(isTagged),
    },
  };
}

function tagValue(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const cleaned = value.replaceAll('\u0000', '').trim();
  return cleaned === '' ? null : cleaned;
}

function isTagged(value: string | null): value is string {
  return value !== null;
}