import { languageTag } from './languages.js';
import { isLibraryFile } from './media-types.js';

/**
 * Finds the subtitle files that belong to a video, by name (issues #611 and
 * #459): `Film.srt`, `Film.en.srt`, `Film.pt-BR.forced.srt`, `Film.en.hi.srt`.
 */

export const SUBTITLE_FILE_FORMATS = ['ass', 'srt', 'ssa', 'vtt'] as const;
export type SubtitleFileFormat = (typeof SUBTITLE_FILE_FORMATS)[number];

export interface SubtitleFile {
  /** Of the file, without its folder. */
  fileName: string;
  format: SubtitleFileFormat;
  /** A tag such as `en`; null when the name has none. */
  language: string | null;
  forced: boolean;
  hearingImpaired: boolean;
  /** What else the name says, such as `Commentary`. */
  name: string | null;
}

const FORCED: ReadonlySet<string> = new Set(['forced', 'foreign']);
const HEARING_IMPAIRED: ReadonlySet<string> = new Set(['cc', 'hi', 'sdh']);
/** Says nothing that a user has to know. */
const NOISE: ReadonlySet<string> = new Set(['default', 'full']);

function splitName(fileName: string): { base: string; extension: string } {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { base: fileName, extension: '' };
  return { base: fileName.slice(0, dot), extension: fileName.slice(dot + 1).toLowerCase() };
}

/**
 * Takes the marks out of a part such as `en-forced` or `pt-BR_sdh`, which else
 * looks like a language with a variant. `hi-IN` is Hindi, so `hi` comes first there.
 */
function splitMarks(part: string): string[] {
  const words = part.split(/[-_\s]+/);
  const isMark = (word: string, index: number) => {
    const text = word.toLowerCase();
    return FORCED.has(text) || (HEARING_IMPAIRED.has(text) && (index > 0 || text !== 'hi'));
  };
  const marks = words.filter(isMark);
  if (marks.length === 0) return [part];
  // `non-forced` says what is so for most files.
  if (/^(?:non|not)$/i.test(words[0]!)) return [];
  const separator = /[-_\s]/.exec(part)?.[0] ?? '';
  return [words.filter((word, index) => !isMark(word, index)).join(separator), ...marks];
}

/** Reads the part between the name of the video and the extension. */
function readParts(parts: string[]): Omit<SubtitleFile, 'fileName' | 'format'> {
  let language: string | null = null;
  let forced = false;
  let hearingImpaired = false;
  let isHindi = false;
  const rest: string[] = [];
  for (const part of parts.flatMap(splitMarks)) {
    const word = part.trim().toLowerCase();
    if (word === '' || NOISE.has(word)) continue;
    if (FORCED.has(word)) forced = true;
    else if (word === 'hi') isHindi = true;
    else if (HEARING_IMPAIRED.has(word)) hearingImpaired = true;
    else if (language === null && languageTag(word) !== null) language = languageTag(word);
    else rest.push(part.trim());
  }
  // `Film.hi.srt` is Hindi, and `Film.en.hi.srt` English for the hard of hearing.
  if (isHindi && language === null) language = 'hi';
  else if (isHindi) hearingImpaired = true;
  return { language, forced, hearingImpaired, name: rest.length === 0 ? null : rest.join(' ') };
}

/** `fileNames` is everything in the folder, so that each file goes to the right video. */
export function findSubtitleFiles(
  videoName: string,
  fileNames: readonly string[],
): SubtitleFile[] {
  const own = splitName(videoName).base.toLowerCase();
  const formats: readonly string[] = SUBTITLE_FILE_FORMATS;
  const all = fileNames.map((fileName) => ({ fileName, ...splitName(fileName) }));
  // `Film.2.en.srt` belongs to `Film.2.mkv`, even though it begins with `Film.` too.
  const longer = all
    .filter(({ fileName }) => isLibraryFile('movies', fileName))
    .map(({ base }) => base.toLowerCase())
    .filter((base) => base.startsWith(`${own}.`));
  const belongsTo = (base: string, video: string) =>
    base === video || base.startsWith(`${video}.`);
  return all
    .filter(({ base, extension }) => {
      const name = base.toLowerCase();
      return (
        formats.includes(extension) &&
        belongsTo(name, own) &&
        !longer.some((other) => belongsTo(name, other))
      );
    })
    .map(({ fileName, base, extension }) => ({
      fileName,
      format: extension as SubtitleFileFormat,
      // By dots: in lower case, a name such as `İstanbul` has another length.
      ...readParts(base.split('.').slice(own.split('.').length)),
    }))
    .sort((a, b) => (a.fileName < b.fileName ? -1 : 1));
}
