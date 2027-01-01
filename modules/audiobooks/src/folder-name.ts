/**
 * Audiobook folder and file naming rules (M24, issue #404) — pure logic,
 * no I/O, following audiobookshelf's naming conventions.
 *
 * A book's folder carries what the folder tree cannot: its title, and the
 * tokens audiobookshelf users write into folder names:
 *   - `[B0015T963C]` anywhere → the ASIN;
 *   - a trailing `{Narrator}` → the narrator(s), in order;
 *   - `Vol 3`, `Book 2` and the tail ` - Volume 3` → the series sequence,
 *     and `6. Title`, `0.5 - Title` and the range `1-3 - Omnibus` behind
 *     their spaced separator — only when the book sits in a series
 *     folder: without one the tokens stay part of the title, and a
 *     number that runs into more of itself ("11.22.63", "1-1984") is a
 *     title, not a sequence (#404 review);
 *   - `1980 - Title`, `(1980) - Title` → the published year; a folder
 *     may carry a sequence and a year together (#404 review);
 *   - `Title - Subtitle` → the subtitle, behind a setting that is off by
 *     default (#404).
 *
 * Author folder names carry several names in credit order — "Terry
 * Pratchett & Neil Gaiman" — which splitCredits keeps, and "Last, First"
 * lists it inverts (#404 review).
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

/**
 * The trailing `{Narrator}` token (#404): braces, never nested. The name
 * is collapsed and trimmed before the tokens run, so the token sits at
 * the very end.
 */
const NARRATOR_TOKEN = /\{([^{}]*)\}$/;

/**
 * `Vol 3`, `Volume 2`, `Book 1`, `#4` — the keyword marks a sequence
 * number. The digit runs carry an explicit bound of three characters: a
 * longer sequence number is absurd, and the bound keeps the backtracking
 * linear (the repo's regex idiom — do not "simplify" the bounds back to
 * unbounded runs). A range inside the keyword carries no spaces around
 * its dash: `1-3` is the range's own shape (#404 review).
 */
// eslint-disable-next-line security/detect-unsafe-regex -- bounded runs of disjoint characters; safe-regex rejects any nesting, bounded or not
const SEQUENCE_KEYWORD = /^(?:vol\.?|volume|book|#)\s*(\d{1,3}(?:\.\d{1,3})?(?:-\d{1,3}(?:\.\d{1,3})?)?)\b/i;

/**
 * A four-digit year ahead of the title: parenthesised it is a year
 * whatever follows; bare it needs its separator, or "1984" stays the title
 * it is (#404).
 */
const YEAR_PARENTHESISED = /^\((\d{4})\)\s*[-–.]?\s*/;
const YEAR_PREFIX = /^(\d{4})\s*[-–.]\s*/;

/**
 * A bare sequence number needs its separator with the spaces: `6. Title`,
 * `0.5 - Title` and the range `1-3 - Omnibus` are numbers, while
 * `101 Dalmatians` is a title and `11.22.63`, `1-1984` and `9-1-1
 * Emergency` carry a longer number — a version, a year, a callsign —
 * not a sequence (#404 review). The range part keeps `1-3` one sequence
 * value, and the digit runs carry the same explicit bound as the keyword
 * regex above.
 */
// eslint-disable-next-line security/detect-unsafe-regex -- bounded runs of disjoint characters; safe-regex rejects any nesting, bounded or not
const SEQUENCE_NUMBER = /^(\d{1,3}(?:\.\d{1,3})?(?:-\d{1,3}(?:\.\d{1,3})?)?)(?: [-–] |\. )/;

/**
 * The keyword number at the end, behind its separator: "Blood of the Fold
 * - Volume 3" carries the number the folder's tail names (#404 review).
 */
// eslint-disable-next-line security/detect-unsafe-regex -- bounded runs of disjoint characters; safe-regex rejects any nesting, bounded or not
const SEQUENCE_KEYWORD_TRAILING = /[-–] (?:vol\.?|volume|book|#) ?(\d{1,3}(?:\.\d{1,3})?(?:-\d{1,3}(?:\.\d{1,3})?)?)$/i;

/**
 * `Title - Subtitle`, a single space around the dash; a hyphen inside a
 * title stays. The name's white space is collapsed before this runs, so
 * the pattern never needs a run of its own (#404 review).
 */
const SUBTITLE_SEPARATOR = / [-–] /;

/** A disc folder: `CD1`, `Disc 2`, `disk_3` (#404's multi-disc sets). */
const DISC_FOLDER = /^(?:cd|disc|disk)[\s._-]*(\d+)$/i;

/** A leading track number of a file inside a book folder (`01 - Chapter`). */
const TRACK_NUMBER = /^(\d{1,3})(?:\D|$)/;

/**
 * A separator left behind by a token that was taken off. The name's white
 * space is collapsed before this runs, so one optional space is all a
 * separator can carry (#404 review).
 */
const TRAILING_SEPARATOR = / ?[-–.]$/;

/** The same at the front, when the token taken off stood ahead of it. */
const LEADING_SEPARATOR = /^[-–.] ?/;

/**
 * A CJK name: the commas and ampersands inside one are not credit
 * separators, so the list comes back as it was split (#404 review,
 * following audiobookshelf).
 */
const CJK_NAME = /[一-鿿぀-ヿ㏰-㏿]/;

/**
 * Splits a credit list into its names, in order: "Terry Pratchett & Neil
 * Gaiman" keeps its order (#404 review). Empty entries drop; a repeated
 * name keeps its first place, which the link's primary key would not
 * allow twice.
 *
 * One separator kind decides the split, in audiobookshelf's priority
 * order — "&" first, then " and ", then ";", and a comma only as the last
 * resort — and every chunk is then split on commas: "A; B" and "A and B"
 * are two names, not one (#404 review).
 *
 * A list whose first entry is a surname with no space of its own — "Tolkien,
 * J.R.R.", "Kishimi, Ichiro & Koga, Fumitake" — is "Last, First", and each
 * pair inverts (#404 review). A mixed list inverts only when every chunk is
 * one clean pair; a chunk that carries an empty entry — "A, , B & B" —
 * keeps its parts as they come. audiobookshelf drops the last part of an
 * odd list instead; here every part stays ("A & B, C" is three names,
 * #404 review's own table).
 */
export function splitCredits(names: string): string[] {
  const input = names.trim();
  if (input === '') return [];
  let chunks: readonly string[];
  if (input.includes('&')) chunks = input.split('&');
  else if (input.includes(' and ')) chunks = input.split(' and ');
  else if (input.includes(';')) chunks = input.split(';');
  else chunks = [input];
  const parts: string[] = [];
  for (const chunk of chunks) {
    for (const part of chunk.split(',')) {
      const cleaned = part.trim();
      if (cleaned !== '' && !parts.includes(cleaned)) parts.push(cleaned);
    }
  }
  // "Last, First" pairs invert: the first entry is a surname's shape — no
  // space of its own, and short enough to be one (#404 review).
  const commaSeparated = input.includes(',');
  const surnameFirst = parts.length > 1 && !parts[0]!.includes(' ') && parts[0]!.length <= 32;
  if (!commaSeparated || !surnameFirst || CJK_NAME.test(input) || parts.length % 2 !== 0) {
    return parts;
  }
  if (chunks.length > 1) {
    // A mixed list inverts only when every chunk is one clean pair; a
    // chunk with an empty entry keeps its parts as they come.
    const everyChunkIsAPair = chunks.every(
      (chunk) => chunk.split(',').filter((part) => part.trim() !== '').length === 2,
    );
    if (!everyChunkIsAPair) return parts;
  }
  const inverted: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    inverted.push(`${parts[index + 1]} ${parts[index]}`);
  }
  return inverted;
}

/**
 * The sequence number a folder name starts with: the keyword form, then a
 * bare number or range (#404). Returns the sequence and the name left
 * behind, with the separator the token stood behind cleaned away; null
 * when the name starts with none.
 */
function takeLeadingSequence(name: string): { sequence: string; rest: string } | null {
  const keyword = SEQUENCE_KEYWORD.exec(name);
  if (keyword !== null) {
    return {
      sequence: keyword[1] ?? '',
      // The separator the keyword stood behind comes off first: the name
      // left behind starts with a space, and the pattern reads a dash or
      // a dot only at the very front.
      rest: name.slice(keyword[0].length).trim().replace(LEADING_SEPARATOR, '').trim(),
    };
  }
  const number = SEQUENCE_NUMBER.exec(name);
  if (number !== null) {
    return { sequence: number[1] ?? '', rest: name.slice(number[0].length).trim() };
  }
  return null;
}

/**
 * Parses what a book's folder name (or a loose file's stem) carries. The
 * tokens come off in the order they are written: the ASIN and the
 * narrator first, then the sequence or the year prefix — a folder may
 * carry both, "Vol 1 - 1994 - Wizards First Rule" (#404 review) — then
 * the subtitle. A name left empty by the tokens keeps itself as the
 * title — a dirty folder never crashes a scan, and never yields a
 * titleless book.
 */
export function parseAudiobookName(name: string, options: AudiobookNameOptions): AudiobookNameParse {
  // Every run of white space collapses to a single space before any
  // pattern runs (#404 review): the patterns below then only ever meet
  // single spaces, which keeps them simple — and linear on a folder
  // name's longest run of tabs, which is what CodeQL's polynomial
  // regex query measures.
  let rest = name.replace(/\s+/g, ' ').trim();
  let asin: string | null = null;
  for (const token of rest.matchAll(ASIN_TOKEN)) {
    if (ASIN_SHAPE.test(token[1] ?? '')) {
      asin ??= (token[1] ?? '').toUpperCase();
      rest = rest.replace(token[0], ' ');
    }
  }
  rest = rest.trim();
  const narrators: string[] = [];
  const narrator = NARRATOR_TOKEN.exec(rest);
  if (narrator !== null) {
    narrators.push(...splitCredits(narrator[1] ?? ''));
    rest = rest.slice(0, narrator.index).trim();
  }
  let sequence: string | null = null;
  let year: number | null = null;
  if (options.allowSequence) {
    const leading = takeLeadingSequence(rest);
    if (leading !== null) {
      sequence = leading.sequence;
      rest = leading.rest;
    }
  }
  // The year is read whatever the sequence already took: "Vol 1 - 1994 -
  // Wizards First Rule" carries both (#404 review).
  const found = YEAR_PARENTHESISED.exec(rest) ?? YEAR_PREFIX.exec(rest);
  if (found !== null) {
    // A four-digit prefix that reads as year 0000 names no year the date
    // columns keep — Postgres answers 22008 — so the book carries no
    // date, the way a folder that names no year does (#405 review).
    const named = Number(found[1]);
    if (named > 0) year = named;
    rest = rest.slice(found[0].length).trim();
    // The year may have stood ahead of the sequence number: "1995 - Book
    // 2 - Stone of Tears" (#404 review).
    if (sequence === null && options.allowSequence) {
      const retry = takeLeadingSequence(rest);
      if (retry !== null) {
        sequence = retry.sequence;
        rest = retry.rest;
      }
    }
  }
  if (sequence === null && options.allowSequence) {
    // The number may sit at the end, behind its separator: "Blood of the
    // Fold - Volume 3" (#404 review).
    const trailing = SEQUENCE_KEYWORD_TRAILING.exec(rest);
    if (trailing !== null) {
      sequence = trailing[1] ?? '';
      rest = rest.slice(0, trailing.index).trim();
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
    .trim()
    .replace(LEADING_SEPARATOR, '')
    .trim()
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