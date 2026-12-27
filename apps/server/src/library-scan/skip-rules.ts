import type { RootFolderModule } from '@mediarr/shared';

/**
 * What a scan leaves out (issue #637). Every rule is in this file. Unfinished
 * downloads mostly need none: they end in `.part`, `.!qB` or the like, which
 * is not a media extension.
 */

/** A folder that holds a file with this name is skipped, with all that is in it. */
export const IGNORE_FILE = '.ignore';

/** aria2 keeps this next to a file for as long as it is incomplete. */
export const UNFINISHED_MARKER = '.aria2';

/** Folders of NAS devices and operating systems, in lower case. */
const SYSTEM_FOLDERS: ReadonlySet<string> = new Set([
  '#recycle',
  '#snapshot',
  '$recycle.bin',
  '@__thumb',
  '@eadir',
  '@recently-snapshot',
  '@recycle',
  '@sharebin',
  '@tmp',
  '@transcode',
  '__macosx',
  'lost+found',
  'network trash folder',
  'recycler',
  'system volume information',
  'temporary items',
]);

/** SABnzbd's names for what it is still unpacking, or failed to unpack. */
const UNPACKING_FOLDER = /^_(unpack|failed)_/i;

/** The folder names Plex and Jellyfin use for what comes with a film or series. */
const EXTRAS_FOLDERS: ReadonlySet<string> = new Set([
  'backdrops',
  'behind the scenes',
  'clips',
  'deleted scenes',
  'extras',
  'featurettes',
  'interviews',
  'other',
  'sample',
  'samples',
  'scenes',
  'shorts',
  'theme-music',
  'trailers',
]);

/** Their endings for the same in file names. Lower case only: `-SCENE` may be a release group. */
const EXTRAS_ENDING =
  /-(behindthescenes|clip|deleted|deletedscene|extra|featurette|interview|other|scene|short)$/;
const TRAILER = /(^|[-._])trailer\d*$/i;
const SAMPLE = /^sample$|^sample[-._]|[-._]sample$/i;
/** Larger than this it is a film with "sample" in its title. */
const MAX_SAMPLE_BYTES = 300 * 1024 * 1024;

function isVideo(moduleId: RootFolderModule): boolean {
  return moduleId === 'tv' || moduleId === 'movies';
}

export function isHidden(name: string): boolean {
  return name.startsWith('.');
}

/** `depth` is 0 for a folder directly in the root folder. */
export function isSkippedFolder(moduleId: RootFolderModule, name: string, depth: number): boolean {
  const lower = name.toLowerCase();
  if (isHidden(name) || SYSTEM_FOLDERS.has(lower) || UNPACKING_FOLDER.test(name)) return true;
  // Directly in the root folder it is a title, such as the series "Extras".
  return depth > 0 && isVideo(moduleId) && EXTRAS_FOLDERS.has(lower);
}

export function isSkippedFile(moduleId: RootFolderModule, name: string, size: number): boolean {
  if (isHidden(name)) return true;
  if (!isVideo(moduleId)) return false;
  const stem = name.slice(0, name.lastIndexOf('.'));
  return (
    EXTRAS_ENDING.test(stem) ||
    TRAILER.test(stem) ||
    (SAMPLE.test(stem) && size <= MAX_SAMPLE_BYTES)
  );
}
