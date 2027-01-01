/**
 * The sidecar files a book carries (M24, issue #405) — pure logic, no I/O.
 *
 * The scan records every file of a book's folder with its role; this picks
 * out the ones the metadata readers read: the exact names `desc.txt`,
 * `reader.txt` and `metadata.json`, and the first `.opf` and `.nfo` by
 * extension — the first in path order wins, the way audiobookshelf's scan
 * data finds them, so a book with two `.nfo` files reads one, not both,
 * and the same book scans the same way every run.
 */

import type { AudiobookFileRole } from '@mediarr/shared';
import { extensionOf } from '../file-types.js';

/** The sidecar files of one book, by what they are; null when it carries none. */
export interface AudiobookSidecarPaths {
  descTxt: string | null;
  readerTxt: string | null;
  metadataJson: string | null;
  opf: string | null;
  nfo: string | null;
}

function fileNameOf(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * The sidecars among a book's files. Only the files the scan recorded as
 * metadata are consulted — a cover, an ebook edition or an audio file is
 * never a sidecar — and the paths sort by themselves, so the first match
 * is the same whatever order the files arrive in.
 *
 * A file the scan has not seen since a while (`missingSince`) is skipped:
 * it is not there to read, and a folder that went offline between the
 * grouping and the read must not answer the book's sidecar with the
 * missing row's path (#405 review — a gone sidecar used to win over the
 * present one that sorts behind it).
 */
export function findAudiobookSidecars(
  files: ReadonlyArray<{ path: string; role: AudiobookFileRole; missingSince: Date | null }>,
): AudiobookSidecarPaths {
  const metadataFiles = files
    .filter(({ role, missingSince }) => role === 'metadata' && missingSince === null)
    .map(({ path }) => path)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sidecars: AudiobookSidecarPaths = {
    descTxt: null,
    readerTxt: null,
    metadataJson: null,
    opf: null,
    nfo: null,
  };
  for (const path of metadataFiles) {
    const name = fileNameOf(path).toLowerCase();
    if (sidecars.descTxt === null && name === 'desc.txt') sidecars.descTxt = path;
    else if (sidecars.readerTxt === null && name === 'reader.txt') sidecars.readerTxt = path;
    else if (sidecars.metadataJson === null && name === 'metadata.json') sidecars.metadataJson = path;
    else if (sidecars.opf === null && extensionOf(path) === 'opf') sidecars.opf = path;
    else if (sidecars.nfo === null && extensionOf(path) === 'nfo') sidecars.nfo = path;
  }
  return sidecars;
}