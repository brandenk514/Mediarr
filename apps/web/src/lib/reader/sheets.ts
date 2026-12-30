/** Where the pages of a PDF are in the scrolled list (#440). No PDF.js in here. */

export interface Box {
  top: number;
  height: number;
}

/** The first and the last page of which something is in the window. */
export function inView(
  boxes: readonly Box[],
  scrollTop: number,
  windowHeight: number,
): { first: number; last: number } {
  const first = boxes.findIndex(({ top, height }) => top + height > scrollTop);
  const last = boxes.findLastIndex(({ top }) => top < scrollTop + windowHeight);
  const end = boxes.length - 1;
  return { first: first < 0 ? end : first, last: Math.max(last, first < 0 ? end : first) };
}

/**
 * Where to scroll to so that what was in the window still is after a page got
 * another size: the same line at the top, and the same point in the middle of
 * the width.
 */
export function keepSpot(
  before: { offset: number; size: number; at: number },
  after: { offset: number; size: number },
  /** What stays in place, from the start of the window. */
  fixed = 0,
): number {
  const share = (before.at + fixed - before.offset) / Math.max(before.size, 1);
  return Math.max(0, after.offset + share * after.size - fixed);
}
