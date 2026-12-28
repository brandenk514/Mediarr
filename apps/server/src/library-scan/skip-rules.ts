import type { RootFolderModule } from '@mediarr/shared';

/**
 * What a scan leaves out (issue #637). Every rule is in this file. Unfinished
 * downloads mostly need none: they end in `.part`, `.!qB` or the like, which
 * is not a media extension.
 */

/**
 * A folder that holds an empty file with this name is skipped, with all that is
 * in it. One with content does not hide the folder: Jellyfin reads patterns
 * from it and leaves out only what they match. A scan does not read them.
 */
export const IGNORE_FILE = '.ignore';
/** A line break alone still counts as empty. */
export const MAX_EMPTY_IGNORE_BYTES = 2n;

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
const EXTRAS_ENDING = /-(behindthescenes|deletedscene|featurette)$/;
/** The endings that are also words a title may end in, such as `the-big-short`: see isExtra. */
const WORD_ENDING = /-(clip|deleted|extra|interview|other|scene|short)$/;
const EPISODE_NUMBER = /s\d+[-._ ]*e\d+|(^|\D)\d{1,2}x\d{2,3}(\D|$)/i;
const TRAILER = /(^|[-._])trailer\d*$/i;
const SAMPLE = /^sample$|^sample[-._]|[-._]sample$/i;
/** Larger than this it is a film with "sample" in its title. */
const MAX_SAMPLE_BYTES = 300 * 1024 * 1024;

function isVideo(moduleId: RootFolderModule): boolean {
  return moduleId === 'tv' || moduleId === 'movies';
}

function stemOf(name: string): string {
  return name.slice(0, name.lastIndexOf('.'));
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

/**
 * Whether the file is a sample of a film or episode rather than one: a
 * name that says so, and small enough to be a sample. Larger than
 * MAX_SAMPLE_BYTES it is a film with "sample" in its title. The download
 * import shares the rule (#639 review): a sample is never placed, linked
 * or counted as one of the torrent's movies.
 */
export function isSample(moduleId: RootFolderModule, name: string, size: number): boolean {
  if (!isVideo(moduleId)) return false;
  const stem = stemOf(name);
  return SAMPLE.test(stem) && size <= MAX_SAMPLE_BYTES;
}

export function isSkippedFile(moduleId: RootFolderModule, name: string, size: number): boolean {
  if (isHidden(name)) return true;
  if (!isVideo(moduleId)) return false;
  const stem = stemOf(name);
  return EXTRAS_ENDING.test(stem) || TRAILER.test(stem) || isSample(moduleId, name, size);
}

/**
 * Whether a file is an extra by an ending that may just as well belong to the
 * title. It is one next to the file it is named after, or in the folder of
 * another video. `files` are the files of the folder that isSkippedFile keeps.
 */
export function isExtra(
  moduleId: RootFolderModule,
  name: string,
  depth: number,
  files: readonly string[],
): boolean {
  if (!isVideo(moduleId)) return false;
  const stem = stemOf(name);
  const ending = WORD_ENDING.exec(stem);
  if (ending === null) return false;
  const owner = stem.slice(0, ending.index);
  const stems = files.map(stemOf);
  if (stems.includes(owner)) return true;
  // Directly in the root folder, and in the folder of a season, the files next
  // to it are other titles.
  if (depth === 0 || (moduleId === 'tv' && EPISODE_NUMBER.test(stem))) return false;
  return stems.some((other) => !WORD_ENDING.test(other));
}
