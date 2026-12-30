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
  /** The contents, once they are known; not at all for a book without any. */
  onToc(toc: readonly TocEntry[]): void;
  /** `byUser` is false for the first one, and when only the layout changed. */
  onMove(position: BookPosition, byUser: boolean): void;
  /** The view cannot go on. */
  onError(error: unknown): void;
  /** A key pressed inside the text, which the page does not hear of by itself. */
  onKey(event: KeyboardEvent): void;
}

export interface BookView {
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
  /** Stands where a page of the book cannot be shown. */
  brokenPageText: string;
  events: BookViewEvents;
}

/** How wide the content of the view may be: without the padding, which `clientWidth` includes. */
export function contentWidth(container: HTMLElement): number {
  const { paddingLeft, paddingRight } = window.getComputedStyle(container);
  return container.clientWidth - (parseFloat(paddingLeft) || 0) - (parseFloat(paddingRight) || 0);
}

/** A place as it is saved: with the edition it is in, which is the one to go on with. */
export function savedPlace(place: string, editionId: string): string {
  return `${place}@${editionId}`;
}

/** The two parts of a saved place. */
export function readSavedPlace(saved: string | null): {
  place: string | null;
  editionId: string | null;
} {
  const [place = null, editionId = null] = saved?.split('@') ?? [];
  return { place, editionId };
}

/**
 * The edition to open: the one asked for, or else the one the user is in, or
 * else one of the same format, or else the first.
 */
export function editionToOpen<Edition extends { id: string; format: string }>(
  editions: readonly Edition[],
  asked: string | undefined,
  saved: string | null,
): Edition | undefined {
  if (asked !== undefined) return editions.find(({ id }) => id === asked);
  const { place, editionId } = readSavedPlace(saved);
  return (
    editions.find(({ id }) => id === editionId) ??
    editions.find(({ format }) => place?.startsWith(`${format}:`)) ??
    editions[0]
  );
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
