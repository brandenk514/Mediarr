/**
 * Audiobook folder and file naming rules (M24, issue #404) — pure logic,
 * no I/O, following audiobookshelf's naming conventions.
 *
 * A book's folder carries what the folder tree cannot: its title, and the
 * tokens audiobookshelf users write into folder names:
 *   - `[B0015T963C]` anywhere → the ASIN;
 *   - a trailing `{Narrator}` → the narrator(s), in order;
 *   - `Vol 3`, `Book 2`, `6. Title`, `0.5 - Title` → the series sequence,
 *     but only when the book sits in a series folder — without one the
 *     tokens stay part of the title ("101 Dalmatians" is a title that
 *     starts with a number, not volume 101);
 *   - `1980 - Title`, `(1980) - Title` → the published year;
 *   - `Title - Subtitle` → the subtitle, behind a setting that is off by
 *     default (#404).
 *
 * Author folder names carry several names in credit order — "Terry
 * Pratchett & Neil Gaiman" — which splitCredits keeps (#404 review).
 * Everything absent is reported as null; nothing is ever guessed across
 * fields.
 */

export interface AudiobookNameParse {
  title: string;
  subtitle: string | null;
  /** The ASIN upper-cased, from a `[B0015T963C]` token; null when absent. */
  asin: string | null;
  /** The published year, from a `1980 - ` or `(1980) - ` prefix; null when absent. */
  year: number | null;
  /**
   * The series sequence as text — "3", "0.5" and "1-3" are real values
   * (the same rationale as the series link's sequence column) — only when
   * the caller allows it; null otherwise.
   */
  sequence: string | null;
  /** The narrators of the trailing `{…}` token, in credit order; empty when absent. */
  narrators: string[];
}

export interface AudiobookNameOptions {
  /** `Title - Subtitle` is a subtitle only behind this setting (#404); off by default. */
  subtitleFromFolder: boolean;
  /**
   * A `Vol 3`/`6.` prefix is a series sequence only when the book sits in
   * a series folder; grouping sets this from the folder depth, and without
   * it the tokens stay part of the title.
   */
  allowSequence: boolean;
}

/**
 * An ASIN: ten alphanumeric characters, the B0 prefix every ASIN assigned
 * since 2007 carries. A bracketed token of another shape — `[FLAC]`,
 * `[Unabridged]` — stays part of the title rather than grading as an ASIN.
 */
const ASIN_TOKEN = /\[([A-Z0-9]{10})\]/gi;
const ASIN_SHAPE = /^B0[A-Z0-9]{8}$/i;

/** The trailing `{Narrator}` token (#404): braces, never nested. */
const NARRATOR_TOKEN = /\{([^{}]*)\}\s*$/;

/**
 * `Vol 3`, `Volume 2`, `Book 1`, `#4` — the keyword marks a sequence
 * number. The digit runs carry an explicit bound of three characters: a
 * longer sequence number is absurd, and the bound keeps the backtracking
 * linear (the repo's regex idiom — do not "simplify" the bounds back to
 * unbounded runs).
 */
// eslint-disable-next-line security/detect-unsafe-regex -- bounded runs of disjoint characters; safe-regex rejects any nesting, bounded or not
const SEQUENCE_KEYWORD = /^(?:vol\.?|volume|book|#)\s*(\d{1,3}(?:\.\d{1,3})?(?:\s*[-–]\s*\d{1,3}(?:\.\d{1,3})?)?)\b/i;

/**
 * A four-digit year ahead of the title: parenthesised it is a year
 * whatever follows; bare it needs its separator, or "1984" stays the title
 * it is (#404).
 */
const YEAR_PARENTHESISED = /^\((\d{4})\)\s*[-–.]?\s*/;
const YEAR_PREFIX = /^(\d{4})\s*[-–.]\s*/;

/**
 * A bare sequence number needs its separator: `6. Title` and `0.5 - Title`
 * are numbers, `101 Dalmatians` is a title. A range (`1-3`) rides along
 * because omnibus editions are named for what they cover. The digit runs
 * carry the same explicit bound as the keyword regex above.
 */
// eslint-disable-next-line security/detect-unsafe-regex -- bounded runs of disjoint characters; safe-regex rejects any nesting, bounded or not
const SEQUENCE_NUMBER = /^(\d{1,3}(?:\.\d{1,3})?(?:\s*[-–]\s*\d{1,3}(?:\.\d{1,3})?)?)\s*(?:[-–]\s*|\.\s*)/;

/** `Title - Subtitle`, spaces around the dash; a hyphen inside a title stays. */
const SUBTITLE_SEPARATOR = /\s+[-–]\s+/;

/** A disc folder: `CD1`, `Disc 2`, `disk_3` (#404's multi-disc sets). */
const DISC_FOLDER = /^(?:cd|disc|disk)[\s._-]*(\d+)$/i;

/** A leading track number of a file inside a book folder (`01 - Chapter`). */
const TRACK_NUMBER = /^(\d{1,3})(?:\D|$)/;

/** A separator left behind by a token that was taken off. */
const TRAILING_SEPARATOR = /[\s]*[-–.][\s]*$/;

/** The same at the front, when the token taken off stood ahead of it. */
const LEADING_SEPARATOR = /^\s*[-–.]\s*/;

/**
 * Splits a credit list into its names, in order: "Terry Pratchett & Neil
 * Gaiman" keeps its order (#404 review). Empty entries drop; a repeated
 * name keeps its first place, which the link's primary key would not
 * allow twice.
 */
export function splitCredits(names: string): string[] {
  const result: string[] = [];
  for (const name of names.split(/[&,]/)) {
    const trimmed = name.trim();
    if (trimmed !== '' && !result.includes(trimmed)) result.push(trimmed);
  }
  return result;
}

/**
 * Parses what a book's folder name (or a loose file's stem) carries. The
 * tokens come off in the order they are written: the ASIN and the
 * narrator first, then the sequence or the year prefix, then the subtitle.
 * A name left empty by the tokens keeps itself as the title — a dirty
 * folder never crashes a scan, and never yields a titleless book.
 */
export function parseAudiobookName(name: string, options: AudiobookNameOptions): AudiobookNameParse {
  let rest = name.trim();
  let asin: string | null = null;
  for (const token of rest.matchAll(ASIN_TOKEN)) {
    if (ASIN_SHAPE.test(token[1] ?? '')) {
      asin ??= (token[1] ?? '').toUpperCase();
      rest = rest.replace(token[0], ' ');
    }
  }
  const narrators: string[] = [];
  const narrator = NARRATOR_TOKEN.exec(rest);
  if (narrator !== null) {
    narrators.push(...splitCredits(narrator[1] ?? ''));
    rest = rest.slice(0, narrator.index).trim();
  }
  let sequence: string | null = null;
  let year: number | null = null;
  if (options.allowSequence) {
    const keyword = SEQUENCE_KEYWORD.exec(rest);
    if (keyword !== null) {
      sequence = keyword[1] ?? null;
      rest = rest.slice(keyword[0].length).trim();
    }
  }
  if (sequence === null) {
    const found = YEAR_PARENTHESISED.exec(rest) ?? YEAR_PREFIX.exec(rest);
    if (found !== null) {
      year = Number(found[1]);
      rest = rest.slice(found[0].length).trim();
    }
  }
  if (sequence === null && options.allowSequence) {
    const number = SEQUENCE_NUMBER.exec(rest);
    if (number !== null) {
      sequence = number[1] ?? null;
      rest = rest.slice(number[0].length).trim();
    }
  }
  let subtitle: string | null = null;
  if (options.subtitleFromFolder) {
    const separator = SUBTITLE_SEPARATOR.exec(rest);
    if (separator !== null) {
      subtitle = rest.slice(separator.index + separator[0].length).trim();
      rest = rest.slice(0, separator.index).trim();
    }
  }
  rest = rest
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LEADING_SEPARATOR, '')
    .replace(TRAILING_SEPARATOR, '')
    .trim();
  return {
    title: rest === '' ? name.trim() : rest,
    subtitle,
    asin,
    year,
    sequence,
    narrators,
  };
}

/**
 * The disc a folder of a book's subfolders names (`CD1`, `Disc 2`), or
 * null when it names none. Files of a folder that names no disc belong to
 * the book without a disc number.
 */
export function parseDiscFolderName(name: string): number | null {
  const match = DISC_FOLDER.exec(name.trim());
  return match === null ? null : Number(match[1]);
}

/**
 * The track number of an audio file inside a book folder, from its leading
 * number (`01 - Chapter`, `02Chapter`); null when the name starts with
 * none. Loose single files are never parsed this way: their name is the
 * book's title, and "101 Dalmatians" is a title, not track 101.
 */
export function parseTrackNumber(fileName: string): number | null {
  const match = TRACK_NUMBER.exec(fileName.trim());
  return match === null ? null : Number(match[1]);
}