import type { ReadingPreferences } from '@mediarr/shared';

/**
 * What the reader's page needs from a book, whatever its format (#440). A view
 * draws into the element it was given and does nothing about buttons and keys.
 */

export interface TocEntry {
  label: string;
  /** 0 for the top level. */
  depth: number;
}

/** Where the user is, in the terms of `POST /progress`. */
export interface BookPlace {
  place: string;
  fraction: number;
}

export interface BookPosition extends BookPlace {
  /** The entry of the contents that this is in; -1 before the first one. */
  tocIndex: number;
  /** The page on the screen: of the chapter in an EPUB, of the book in a PDF. */
  page: number;
  pages: number;
  /** Null in a PDF, which is one long run of pages. */
  chapter: { number: number; count: number } | null;
  hasPrevious: boolean;
  hasNext: boolean;
}

export interface BookViewEvents {
  /** `byUser` is false for the first one, and when only the layout changed. */
  onMove(position: BookPosition, byUser: boolean): void;
  /** The view cannot go on. */
  onError(error: unknown): void;
  /** A key pressed inside the text, which the page does not hear of by itself. */
  onKey(event: KeyboardEvent): void;
}

export interface BookView {
  toc: readonly TocEntry[];
  /** Whether "next" is to the left, as in Hebrew and Arabic. */
  isRightToLeft(): boolean;
  /** One page on or back, or a screen when scrolling. */
  turn(by: 1 | -1): void;
  /** To the start of the next chapter, or of this one and then the one before. */
  turnChapter(by: 1 | -1): void;
  /** Up or down by a line or two; only does something when there is more to see. */
  scroll(by: 1 | -1): void;
  goToEntry(index: number): void;
  /** A click or tap in the text. True when it was on a link, which is then followed. */
  followLink(clientX: number, clientY: number): boolean;
  isLink(clientX: number, clientY: number): boolean;
  setPreferences(preferences: ReadingPreferences): void;
  /** Null where the size of the text is changed instead. */
  setZoom: ((zoom: number) => void) | null;
  close(): void;
}

/** What opens a book: its place, as saved by this reader or by another file of the book. */
export interface OpenBookOptions {
  /** Says which version of the file it is. */
  version: string;
  start: { place: string | null; fraction: number | null };
  preferences: ReadingPreferences;
  events: BookViewEvents;
}

/**
 * The place of this very file, as numbers; null for one of another file or
 * version, where only the fraction means something.
 */
export function placeIn(
  place: string | null,
  format: 'epub' | 'pdf',
  version: string,
): number[] | null {
  const start = `${format}:${version}:`;
  if (place === null || !place.startsWith(start)) return null;
  const numbers = place.slice(start.length).split(':');
  return numbers.every((text) => /^\d{1,10}$/.test(text)) ? numbers.map(Number) : null;
}
