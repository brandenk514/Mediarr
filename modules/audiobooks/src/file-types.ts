import type { AudiobookFileRole } from '@mediarr/shared';

/**
 * The file vocabulary of the audiobooks module (M24, issue #403), taken
 * from audiobookshelf's scanner lists (its server/utils/globals.js): a
 * book's folder can hold audio files, an ebook edition, cover images and
 * sidecar files, and a scan records each with its role (AUDIOBOOK_FILE_ROLE
 * in @mediarr/shared). Extensions compare lower-cased, like audiobookshelf
 * does; a name whose extension is none of these is not a library file —
 * the scanner leaves it out rather than recording it as `other`.
 */

/** Audio files — what a book plays (audiobookshelf's SupportedAudioTypes). */
export const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  'm4b',
  'mp3',
  'm4a',
  'flac',
  'opus',
  'ogg',
  'oga',
  'mp4',
  'aac',
  'wma',
  'aiff',
  'aif',
  'wav',
  'webm',
  'webma',
  'mka',
  'awb',
  'caf',
  'mpg',
  'mpeg',
]);

/** Ebook editions that ride along with the audio (SupportedEbookTypes). */
export const EBOOK_EXTENSIONS: ReadonlySet<string> = new Set([
  'epub',
  'pdf',
  'mobi',
  'azw3',
  'cbr',
  'cbz',
]);

/** Cover images (SupportedImageTypes). */
export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp']);

/**
 * Sidecar files: text notes and metadata documents (audiobookshelf's
 * TextFileTypes and MetadataFileTypes).
 */
export const SIDECAR_EXTENSIONS: ReadonlySet<string> = new Set([
  'txt',
  'nfo',
  'opf',
  'abs',
  'xml',
  'json',
]);

/**
 * The lowercased extension of a path, '' when it has none — the same rule
 * the download import's layout uses: the part after the last dot of the
 * file name. A name that is only a dot-file (".mp3") has no extension.
 * Exported for the sidecar selection (#405), which reads the same rule.
 */
export function extensionOf(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  const name = normalized.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * What a file in a book's folder is for, or null when the extension is
 * none of audiobookshelf's lists — the scanner records only what this
 * answers. `other` is in the role vocabulary but no extension maps to it:
 * a file that fits no role is left out, never guessed.
 */
export function parseAudiobookFileRole(filePath: string): AudiobookFileRole | null {
  const extension = extensionOf(filePath);
  if (extension === '') {
    return null;
  }
  if (AUDIO_EXTENSIONS.has(extension)) {
    return 'audio';
  }
  if (EBOOK_EXTENSIONS.has(extension)) {
    return 'ebook';
  }
  if (IMAGE_EXTENSIONS.has(extension)) {
    return 'cover';
  }
  if (SIDECAR_EXTENSIONS.has(extension)) {
    return 'metadata';
  }
  return null;
}