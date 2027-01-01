/**
 * Audiobookshelf's `metadata.json` sidecar (M24, issue #405) — pure logic,
 * no I/O.
 *
 * People moving over from audiobookshelf keep their edits in this file:
 * a JSON document of the book's fields, at the precision audiobookshelf
 * writes them in — the series as `Name #1` strings, the dates as strings,
 * the chapters in seconds. The scan reads it beside the audio files, and
 * the precedence setting decides where it lands (#405): by default it is
 * the last source, so a person's edits win over every scan's reading —
 * reorder it and they lose to whatever now follows it, the way the setting
 * promises.
 *
 * Every key is validated by the type audiobookshelf's own reader expects
 * (`abmetadataGenerator`): a key of the wrong shape is dropped and the
 * rest survive, and a file that is not JSON at all is no sidecar. The
 * chapters are the one nested value, and one bad entry makes the whole
 * chapter list unusable — the book keeps the chapters the audio files
 * carry, the way audiobookshelf's validation answers null.
 */

import type { DatePrecision } from '@mediarr/shared';
import { parsePreciseDate } from '@mediarr/shared';
import type { AudiobookChapterInput, AudiobookMetadata } from './metadata.js';
import { dedupeNames, emptyAudiobookMetadata, parseSeriesString } from './metadata.js';

/** The keys audiobookshelf's book metadata carries, by the type it expects. */
const STRING_KEYS = new Set([
  'title',
  'subtitle',
  'publishedYear',
  'publishedDate',
  'publisher',
  'description',
  'isbn',
  'asin',
  'language',
]);
const STRING_ARRAY_KEYS = new Set(['tags', 'authors', 'narrators', 'series', 'genres']);
const BOOLEAN_KEYS = new Set(['explicit', 'abridged']);
/** The order the keys run in: the date after the year, so the full date wins. */
const KEY_ORDER = [
  'title',
  'subtitle',
  'publishedYear',
  'publishedDate',
  'publisher',
  'description',
  'isbn',
  'asin',
  'language',
  'tags',
  'authors',
  'narrators',
  'series',
  'genres',
  'explicit',
  'abridged',
] as const;

/**
 * A JSON string may carry the `\u0000` escape, and Postgres text rejects a
 * NUL wherever it lands — the store answered 22021 for a file that held one
 * and the book ended the run (#405 review): the zero characters come off
 * every value the file carries.
 */
function stripNulls(value: string): string {
  return value.replaceAll('\u0000', '');
}

function stringValue(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') {
    const cleaned = stripNulls(value);
    // An empty string says nothing, it does not clear: the fold keeps what
    // the earlier sources said, the way a JSON null does (#405 review —
    // `"title": ""` used to overwrite the folder's title with nothing).
    return cleaned.trim() === '' ? null : cleaned;
  }
  return undefined;
}

function booleanValue(value: unknown): boolean | null | undefined {
  if (value === null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return undefined;
}

/**
 * The chapters of the file, in the seconds audiobookshelf writes them, to
 * milliseconds. One entry of the wrong shape — a time that is not a
 * number, a title that is empty — makes the whole list unusable, and the
 * book keeps the chapters the audio files carry (#405, audiobookshelf's
 * `cleanChaptersArray`).
 */
/**
 * The widest time the chapter columns keep — integer milliseconds, the cap
 * ffprobe runs its own durations behind (#405 review): a chapter whose time
 * runs past it overflows the column and the store answers 22003, so a list
 * carrying one is refused whole, the way a bad shape is.
 */
export const MAX_CHAPTER_MS = 2_147_483_647;

function chapterValue(value: unknown): AudiobookChapterInput[] | null {
  if (!Array.isArray(value)) return null;
  const chapters: AudiobookChapterInput[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { start, end, title } = entry as { start?: unknown; end?: unknown; title?: unknown };
    if (typeof start !== 'number' || !Number.isFinite(start)) return null;
    if (typeof end !== 'number' || !Number.isFinite(end)) return null;
    if (typeof title !== 'string') return null;
    const startMs = Math.round(start * 1000);
    let endMs = Math.round(end * 1000);
    // A time that is negative or runs past the widest keeps no chapter:
    // 99,999,999 seconds is 99 billion milliseconds and no integer holds
    // it (#405 review).
    if (startMs < 0 || startMs > MAX_CHAPTER_MS) return null;
    if (endMs < 0 || endMs > MAX_CHAPTER_MS) return null;
    // A time that runs backwards is damage, and the chapter keeps its
    // start, the way the files' own chapter tables are settled (#405): a
    // damaged sidecar never stores a chapter that runs backwards.
    if (endMs < startMs) endMs = startMs;
    const chapterTitle = stripNulls(title).trim();
    if (chapterTitle === '') return null;
    chapters.push({ startMs, endMs, title: chapterTitle });
  }
  return chapters;
}

function preciseDate(raw: unknown): { date: string; precision: DatePrecision } | null {
  const parsed = parsePreciseDate(raw);
  return parsed === null ? null : { date: parsed.date, precision: parsed.precision };
}

function applyStringKey(metadata: AudiobookMetadata, key: string, value: string): void {
  switch (key) {
    case 'title':
      metadata.title = value;
      break;
    case 'subtitle':
      metadata.subtitle = value;
      break;
    case 'publisher':
      metadata.publisher = value;
      break;
    case 'description':
      metadata.description = value;
      break;
    case 'isbn':
      metadata.isbn = value;
      break;
    case 'asin':
      metadata.asin = value.toUpperCase();
      break;
    case 'language':
      metadata.language = value;
      break;
    case 'publishedYear':
    case 'publishedDate': {
      // The date and its precision are one value (#596): both land or
      // neither.
      const parsed = preciseDate(value);
      if (parsed !== null) {
        metadata.publishDate = parsed.date;
        metadata.publishPrecision = parsed.precision;
      }
      break;
    }
  }
}

function applyArrayKey(metadata: AudiobookMetadata, key: string, names: string[]): void {
  switch (key) {
    case 'tags':
      metadata.tags = names;
      break;
    case 'authors':
      metadata.authors = names;
      break;
    case 'narrators':
      metadata.narrators = names;
      break;
    case 'genres':
      metadata.genres = names;
      break;
    case 'series': {
      // The series are `Name #1` strings; one of them is the book's
      // series, the first that parses (#405).
      for (const name of names) {
        const parsed = parseSeriesString(name);
        if (parsed !== null) {
          metadata.series = parsed;
          break;
        }
      }
      break;
    }
  }
}

/**
 * Reads audiobookshelf's `metadata.json`. Never throws: a file that is not
 * JSON answers null — no sidecar — and the fold goes on with the sources
 * around it. An old file that nests everything under `metadata` is read
 * the way audiobookshelf's own reader flattens it.
 */
export function parseAudiobookMetadataJson(text: string): AudiobookMetadata | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const fields = data as Record<string, unknown>;
  // The old shape nested the keys under "metadata" (#405).
  const nested = fields['metadata'];
  const source: Record<string, unknown> =
    typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? { ...fields, ...(nested as Record<string, unknown>) }
      : fields;

  const present = new Map<string, unknown>(Object.entries(source));
  const metadata = emptyAudiobookMetadata();
  // A JSON null says nothing, it does not clear: the fold keeps what the
  // earlier sources said, and a title column cannot hold a null anyway.
  // The keys run in the fixed order, the date after the year, so the full
  // date wins when a file carries both — audiobookshelf's own key order
  // (#405).
  for (const key of KEY_ORDER) {
    if (!present.has(key)) continue;
    const value = present.get(key);
    if (STRING_KEYS.has(key)) {
      const text = stringValue(value);
      if (text === null || text === undefined) continue;
      applyStringKey(metadata, key, text);
    } else if (STRING_ARRAY_KEYS.has(key)) {
      if (value === null || !Array.isArray(value)) continue;
      // The zero characters come off before the dedupe: a name that is all
      // of them becomes an empty one and drops out (#405 review).
      const names = value.map((name) => (typeof name === 'string' ? stripNulls(name) : name));
      applyArrayKey(metadata, key, dedupeNames(names));
    } else if (BOOLEAN_KEYS.has(key)) {
      const flag = booleanValue(value);
      if (flag === null || flag === undefined) continue;
      if (key === 'explicit') metadata.explicit = flag;
      else metadata.abridged = flag;
    }
  }
  if ('chapters' in source) {
    const chapters = chapterValue(source['chapters']);
    // An empty list says the book has no chapters of its own — which is no
    // sidecar's chapters to fold: audiobookshelf's own reader skips the
    // empty ones (#405).
    if (chapters !== null && chapters.length > 0) {
      metadata.chapters = { chapters, source: 'metadata_json' };
    }
  }
  return metadata;
}