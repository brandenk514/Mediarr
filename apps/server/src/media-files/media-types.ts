import { parseAudiobookFileRole } from '@mediarr/module-audiobooks';
import { parseBookFormat } from '@mediarr/module-books';
import { parseMusicQuality } from '@mediarr/module-music';
import type { RootFolderModule } from '@mediarr/shared';
import { extensionOf } from '../download-import/layout.js';

/** Which files belong to a module: one place for the download import and the scanner. */

/** The modules grade video from tokens, not extensions, so the server owns this list. */
const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  'mkv',
  'mp4',
  'avi',
  'm4v',
  'mov',
  'wmv',
  'webm',
  'mpg',
  'mpeg',
  'ts',
  'm2ts',
  'vob',
  'flv',
  '3gp',
]);

/**
 * What a library may already hold but Mediarr does not import. The scanner has
 * to know these too: a title whose only file is not recognised counts as
 * missing, and would be downloaded again.
 */
const MORE_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  'ogv',
  'mts',
  'iso',
  'divx',
  'asf',
  'rmvb',
]);
const MORE_MUSIC_EXTENSIONS: ReadonlySet<string> = new Set(['wma', 'ape', 'wv', 'mpc', 'dsf', 'dff']);
/** Comics and older e-book formats; the audiobooks module carries its own vocabulary (#403). */
const MORE_BOOK_EXTENSIONS: ReadonlySet<string> = new Set([
  'azw4',
  'cb7',
  'cbr',
  'cbt',
  'cbz',
  'djvu',
  'kfx',
  'lit',
  'lrf',
  'pdb',
  'prc',
]);

/** Whether the download import places this file; subtitles stay out. */
export function isMediaFile(moduleId: RootFolderModule, filePath: string): boolean {
  switch (moduleId) {
    case 'music':
      // The music module's extension→format map IS the audio vocabulary.
      return parseMusicQuality(filePath) !== null;
    case 'books':
      // Same for the books module's ebook vocabulary.
      return parseBookFormat(filePath) !== null;
    case 'audiobooks': {
      // A download places what a book plays and reads — its audio files
      // and ebook editions (#403); covers and sidecars ride along with a
      // scan, in isLibraryFile below.
      const role = parseAudiobookFileRole(filePath);
      return role === 'audio' || role === 'ebook';
    }
    case 'tv':
    case 'movies':
      return VIDEO_EXTENSIONS.has(extensionOf(filePath));
  }
}

/** Whether a scan of the module's root folders records this file (issue #637). */
export function isLibraryFile(moduleId: RootFolderModule, filePath: string): boolean {
  if (isMediaFile(moduleId, filePath)) return true;
  switch (moduleId) {
    case 'music':
      return MORE_MUSIC_EXTENSIONS.has(extensionOf(filePath));
    case 'books':
      return MORE_BOOK_EXTENSIONS.has(extensionOf(filePath));
    case 'audiobooks':
      // The role vocabulary answers everything a scan of a book's folder
      // records — audio, ebook, cover and sidecar alike (#403, #404);
      // no library-only extension sits beside it.
      return parseAudiobookFileRole(filePath) !== null;
    case 'tv':
    case 'movies':
      return MORE_VIDEO_EXTENSIONS.has(extensionOf(filePath));
  }
}
