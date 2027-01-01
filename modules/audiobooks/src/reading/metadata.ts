/**
 * The metadata a source says about a book (M24, issue #405) — pure logic,
 * no I/O. Every metadata source (the folder name, the audio files' tags,
 * and the sidecar files) answers in this one shape, and the scan folds the
 * sources together in the order the precedence setting names: each source
 * in turn overwrites what the sources before it said, so the last source
 * in the list wins — audiobookshelf's `metadataPrecedence` under another
 * name. A source that says nothing about a field leaves what the earlier
 * sources said, the way a folder that names no ASIN leaves the book's
 * alone (#404).
 *
 * The sidecar readers and the audio-tag mapping in the scan build this
 * shape; the fold never reaches out to a file, and the fields a person
 * locks are kept by the caller, which compares against the book's row.
 */

import type { AudiobookChapterSource, DatePrecision } from '@mediarr/shared';

/** A chapter of a book, at times relative to the whole book (#405). */
export interface AudiobookChapterInput {
  startMs: number;
  /** Null when the source says no end; the scan fills it from the next chapter or the book's length. */
  endMs: number | null;
  title: string | null;
}

/** One source's chapters, with where they came from (#405). */
export interface AudiobookChapterSet {
  chapters: AudiobookChapterInput[];
  source: AudiobookChapterSource;
}

/** What one metadata source says about a book; null and empty mean "says nothing". */
export interface AudiobookMetadata {
  title: string | null;
  subtitle: string | null;
  description: string | null;
  publisher: string | null;
  /** A calendar day at the precision the source reported it at (#596's convention). */
  publishDate: string | null;
  publishPrecision: DatePrecision | null;
  language: string | null;
  asin: string | null;
  isbn: string | null;
  genres: string[];
  tags: string[];
  /** In credit order, as the source names them. */
  authors: string[];
  narrators: string[];
  series: { name: string; sequence: string | null } | null;
  explicit: boolean | null;
  abridged: boolean | null;
  /**
   * The chapters a source carries (#405): the audio files' own — markers,
   * embedded chapters or one per file — or a `metadata.json` sidecar's.
   * Null or empty says the source carries no chapters and leaves what the
   * earlier sources said.
   */
  chapters: AudiobookChapterSet | null;
}

/** An empty source: a file that is not there, or one that says nothing. */
export function emptyAudiobookMetadata(): AudiobookMetadata {
  return {
    title: null,
    subtitle: null,
    description: null,
    publisher: null,
    publishDate: null,
    publishPrecision: null,
    language: null,
    asin: null,
    isbn: null,
    genres: [],
    tags: [],
    authors: [],
    narrators: [],
    series: null,
    explicit: null,
    abridged: null,
    chapters: null,
  };
}

function mergeList(current: string[], next: string[]): string[] {
  return next.length > 0 ? next : current;
}

/**
 * Folds the sources together in order: each one overwrites what the sources
 * before it said, field by field, so the last source in the list wins
 * (#405). A field the source does not carry — null, an empty list, no
 * chapters — keeps what the earlier sources said. The result answers in the
 * same shape the sources do.
 */
export function foldAudiobookMetadata(sources: readonly AudiobookMetadata[]): AudiobookMetadata {
  const folded = emptyAudiobookMetadata();
  for (const source of sources) {
    if (source.title !== null) folded.title = source.title;
    if (source.subtitle !== null) folded.subtitle = source.subtitle;
    if (source.description !== null) folded.description = source.description;
    if (source.publisher !== null) folded.publisher = source.publisher;
    // The date and its precision are one value: a source that carries one
    // carries the other, and the two land or stay out together (#596).
    if (source.publishDate !== null && source.publishPrecision !== null) {
      folded.publishDate = source.publishDate;
      folded.publishPrecision = source.publishPrecision;
    }
    if (source.language !== null) folded.language = source.language;
    if (source.asin !== null) folded.asin = source.asin;
    if (source.isbn !== null) folded.isbn = source.isbn;
    folded.genres = mergeList(folded.genres, source.genres);
    folded.tags = mergeList(folded.tags, source.tags);
    folded.authors = mergeList(folded.authors, source.authors);
    folded.narrators = mergeList(folded.narrators, source.narrators);
    if (source.series !== null) folded.series = source.series;
    if (source.explicit !== null) folded.explicit = source.explicit;
    if (source.abridged !== null) folded.abridged = source.abridged;
    if (source.chapters !== null && source.chapters.chapters.length > 0) {
      folded.chapters = source.chapters;
    }
  }
  return folded;
}

/**
 * Splits a genre tag into its genres (audiobookshelf's `parseGenresString`):
 * the first separator kind the value carries decides the split — "/" then
 * "//" then ";" — and every part is trimmed, the empty ones dropped. A value
 * with no separator is one genre.
 */
export function parseGenresString(value: string | null): string[] {
  if (value === null) return [];
  for (const separator of ['/', '//', ';']) {
    if (value.includes(separator)) {
      return value
        .split(separator)
        .map((genre) => genre.trim())
        .filter((genre) => genre !== '');
    }
  }
  return value.trim() === '' ? [] : [value.trim()];
}

/**
 * A series string to its name and sequence (audiobookshelf's
 * `parseSeriesString`): `Name #1a` is "Name" at "1a". The sequence is any
 * run of characters behind the " #" that carries no whitespace and no
 * second "#". A string with no such tail is the whole name, with no
 * sequence.
 */
export function parseSeriesString(value: string): { name: string; sequence: string | null } | null {
  if (value.trim() === '') return null;
  const match = / #([^#\s]+)$/.exec(value);
  if (match === null) return { name: value.trim(), sequence: null };
  return { name: value.slice(0, match.index).trim(), sequence: match[1] ?? null };
}

/**
 * Trims a list of names, drops the empty ones and the repeats, and keeps the
 * first spelling (audiobookshelf's `dedupeNames`) — the lists a sidecar
 * carries are deduped this way, so a repeated name never gets two rows.
 */
export function dedupeNames(names: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const name of names) {
    if (typeof name !== 'string') continue;
    const trimmed = name.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    deduped.push(trimmed);
  }
  return deduped;
}