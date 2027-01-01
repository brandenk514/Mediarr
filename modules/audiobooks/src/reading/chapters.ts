/**
 * A book's chapters from its audio files (M24, issue #405) — pure logic,
 * no I/O. Three sources, in the order the issue names them:
 *
 *   1. the OverDrive media markers — the XML every track of an OverDrive
 *      book repeats, naming each chapter and its place in that track. They
 *      are used only when every file carries them, the way audiobookshelf
 *      requires; their times are relative to their own file, so the scan
 *      offsets them by the files before theirs;
 *   2. the chapters embedded in the files — a single file's own chapter
 *      table, or the table every file repeats when it runs past the first
 *      file's end, or every file's table offset across the book with the
 *      near-zero-length entries multi-file books carry at their seams
 *      dropped (audiobookshelf's issue #3361) — and the files that carry
 *      no table of their own take one chapter each (#405 review);
 *   3. one chapter per file, when the files carry none and the book has
 *      more than one — titled by the files' own title tags when every one
 *      of them carries a different title that is not the book's, and by
 *      the file names otherwise.
 *
 * A single file with no embedded chapters and no markers is a book of one
 * chapter, and carries no chapter rows: its length is the book's length.
 */

import type { AudiobookChapterInput, AudiobookChapterSet } from './metadata.js';
import { MAX_CHAPTER_MS } from './metadata-json.js';

/** What one audio file says about the book's chapters (#405). */
export interface AudiobookFileChapterFacts {
  /** Relative to the root folder; the per-file chapter's title falls back on it. */
  path: string;
  /** The file's length; null when the file does not say, and the file then sits the chapters out. */
  durationMs: number | null;
  /** The chapters embedded in the file, at times relative to it; null when it carries none. */
  embedded: AudiobookChapterInput[] | null;
  /** The OverDrive media markers the file's tags carry; null when it carries none. */
  markers: Array<{ title: string; timeMs: number }> | null;
  /** The file's own title tag: the per-file chapter's title when all files carry one. */
  tagTitle: string | null;
}

/** Overdrive's weird subchapters: "(2)" behind a name, or "continued" (#405). */
const WEIRD_CHAPTER = /([(]\d|[cC]ontinued)/;

/** A chapter of less than this is a seam entry multi-file books carry, not a chapter (#3361). */
const MIN_CHAPTER_MS = 100;

function stemOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * The OverDrive chapters of the whole book, or null when the markers do
 * not cover it: every file must carry them, and at least one marker must
 * survive — a file whose markers are all weird subchapters leaves the book
 * to its embedded chapters, the way audiobookshelf's empty answer does.
 *
 * A marker's time is relative to its own file, so each file's chapters sit
 * behind the lengths of the files before it; a chapter ends where the next
 * one starts, and the last at the book's length. The markers within a file
 * sort by their time — OverDrive writes them in order, and a file that
 * does not must not decide the chapter order.
 */
function overdriveChapters(files: readonly AudiobookFileChapterFacts[]): AudiobookChapterSet | null {
  if (files.some((file) => file.markers === null)) return null;
  const chapters: AudiobookChapterInput[] = [];
  let offset = 0;
  for (const file of files) {
    const kept = (file.markers ?? [])
      .filter((marker) => !WEIRD_CHAPTER.test(marker.title))
      .sort((a, b) => a.timeMs - b.timeMs);
    for (const marker of kept) {
      chapters.push({ startMs: offset + marker.timeMs, endMs: null, title: marker.title });
    }
    if (file.durationMs !== null) offset += file.durationMs;
  }
  if (chapters.length === 0) return null;
  fillEnds(chapters, offset);
  return { chapters, source: 'overdrive' };
}

/**
 * The embedded chapters of the whole book, or null when no file carries
 * an embedded table. A file's table is the book's when the book is one
 * file, or when every file carries the same table that runs past the
 * first file's end — the copies multi-file OverDrive and M4B books embed
 * in every part. A table that fits inside the first file is every part's
 * own and offsets across the book like the rest: three 3-second files
 * each carrying one 0–3s chapter are three chapters, not one (#405
 * review).
 *
 * The files that carry no table of their own take one chapter each,
 * titled the way the per-file chapters are titled — the first file's
 * absence used to throw every other file's table away (#405 review).
 *
 * A file whose length the reader did not establish sits its chapters out
 * and adds nothing to the offsets, the way audiobookshelf's `if
 * (file.duration)` does: its neighbours' times stay where the file's own
 * length puts them, and the next scan that reads the file corrects them.
 */
/** A chapter table as one string: two files' tables are the same when the strings match. */
function tableOf(chapters: readonly AudiobookChapterInput[]): string {
  return chapters.map((chapter) => `${chapter.title ?? ''}\u0000${chapter.startMs}`).join('\u0001');
}

function embeddedChapters(
  files: readonly AudiobookFileChapterFacts[],
  bookTitle: string,
): AudiobookChapterSet | null {
  const firstEmbedded = files[0]?.embedded ?? null;
  const anyEmbedded = files.some((file) => file.embedded !== null && file.embedded.length > 0);
  if (!anyEmbedded) return null;
  // The copies multi-file books embed in every part: every file's table is
  // the first file's — and such a table is the whole book's only when it
  // runs past the first file's end; one that fits inside the first file
  // is every part's own (#405 review).
  const sameTable =
    firstEmbedded !== null &&
    files.every(
      (file) => file.embedded !== null && tableOf(file.embedded) === tableOf(firstEmbedded),
    );
  const firstDurationMs = files[0]?.durationMs ?? null;
  const runsPastFirstFile =
    firstDurationMs === null ||
    (firstEmbedded ?? []).some((chapter) => (chapter.endMs ?? chapter.startMs) > firstDurationMs);
  if (files.length === 1 || (sameTable && runsPastFirstFile)) {
    const chapters = (firstEmbedded ?? []).map((chapter) => ({ ...chapter }));
    // The table's own ends usually stand; a missing one is the next
    // chapter's start, and the last one the book's length — the sum of
    // the files' lengths, the way the offset path below totals it.
    const total = files.reduce((sum, file) => sum + (file.durationMs ?? 0), 0);
    fillEnds(chapters, total);
    return { chapters, source: 'embedded' };
  }
  const chapters: AudiobookChapterInput[] = [];
  // The files that carry no table of their own take one chapter each, the
  // way the per-file chapters are titled: their own title tags when every
  // one of them carries a different one that is not the book's, and the
  // file's name otherwise (#405 review).
  const bare = files.filter(
    (file) => file.durationMs !== null && (file.embedded === null || file.embedded.length === 0),
  );
  const tagged = bare.every(
    (file) => file.tagTitle !== null && file.tagTitle !== '' && file.tagTitle !== bookTitle,
  );
  const unique = tagged && new Set(bare.map((file) => file.tagTitle)).size === bare.length;
  const total = files.reduce((sum, file) => sum + (file.durationMs ?? 0), 0);
  let offset = 0;
  for (const file of files) {
    if (file.durationMs === null) continue;
    if (file.embedded === null || file.embedded.length === 0) {
      chapters.push({
        startMs: offset,
        endMs: offset + file.durationMs,
        title: unique ? (file.tagTitle ?? null) : stemOf(file.path),
      });
      offset += file.durationMs;
      continue;
    }
    for (const chapter of file.embedded) {
      // The seam entries: a chapter of near-zero length is the previous
      // file's last chapter repeated at the seam (#3361).
      if (chapter.endMs !== null && chapter.endMs - chapter.startMs < MIN_CHAPTER_MS) continue;
      chapters.push({
        startMs: offset + chapter.startMs,
        endMs: chapter.endMs === null ? null : offset + chapter.endMs,
        title: chapter.title,
      });
    }
    offset += file.durationMs;
  }
  fillEnds(chapters, total);
  return { chapters, source: 'embedded' };
}

/**
 * One chapter per file: the files play in order, each a chapter from where
 * the one before it ended to where it ends itself. The title is the file's
 * own title tag when every file carries one, every tag is a different one,
 * and none of them is the book's — the criterion audiobookshelf applies —
 * and the file's name otherwise (#405).
 */
function perFileChapters(files: readonly AudiobookFileChapterFacts[], bookTitle: string): AudiobookChapterSet | null {
  if (files.length < 2) return null;
  const tagged = files.every(
    (file) => file.tagTitle !== null && file.tagTitle !== '' && file.tagTitle !== bookTitle,
  );
  const unique = tagged && new Set(files.map((file) => file.tagTitle)).size === files.length;
  const chapters: AudiobookChapterInput[] = [];
  let offset = 0;
  for (const file of files) {
    if (file.durationMs === null) continue;
    chapters.push({
      startMs: offset,
      endMs: offset + file.durationMs,
      title: unique ? (file.tagTitle ?? null) : stemOf(file.path),
    });
    offset += file.durationMs;
  }
  if (chapters.length === 0) return null;
  return { chapters, source: 'file' };
}

/**
 * Every chapter that says no end gets the next chapter's start, and the
 * last one the book's length — the rule OverDrive's own chapters are read
 * with (#405). A chapter whose end is behind its start keeps its start: a
 * damaged table never stores a chapter that runs backwards.
 */
function fillEnds(chapters: AudiobookChapterInput[], totalMs: number): void {
  // The chapters run in order, so the walk carries the one before it: its
  // missing end is the chapter that follows' start.
  let previous: AudiobookChapterInput | null = null;
  for (const chapter of chapters) {
    if (previous !== null && previous.endMs === null) previous.endMs = chapter.startMs;
    previous = chapter;
  }
  for (const chapter of chapters) {
    if (chapter.endMs === null) chapter.endMs = totalMs;
    if (chapter.endMs < chapter.startMs) chapter.endMs = chapter.startMs;
  }
}

/**
 * The chapter times capped at the widest integer the chapter columns
 * hold (#405 review): the offsets sum the files' lengths, and a book of
 * files that each run near twenty-four days sums past what an integer
 * column holds — the store answers 22003 — so a time past the cap keeps
 * the cap, and the chapter structure stands.
 */
function capChapterTimes(set: AudiobookChapterSet | null): AudiobookChapterSet | null {
  if (set === null) return null;
  for (const chapter of set.chapters) {
    chapter.startMs = Math.min(chapter.startMs, MAX_CHAPTER_MS);
    chapter.endMs = chapter.endMs === null ? null : Math.min(chapter.endMs, MAX_CHAPTER_MS);
  }
  return set;
}

/**
 * The book's chapters from its audio files, in play order, or null when no
 * source has any. The book's title picks the per-file chapters' titles,
 * and the chapters come back with where they came from — the scan stores
 * it beside them (#405).
 */
export function mergeAudiobookChapters(
  files: readonly AudiobookFileChapterFacts[],
  bookTitle: string,
): AudiobookChapterSet | null {
  const overdrive = overdriveChapters(files);
  if (overdrive !== null) return capChapterTimes(overdrive);
  const embedded = embeddedChapters(files, bookTitle);
  if (embedded !== null) return capChapterTimes(embedded);
  return capChapterTimes(perFileChapters(files, bookTitle));
}