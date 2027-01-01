/**
 * Cleaning a series position to a plain number (M24, issue #407) — pure
 * logic, no I/O. The sources carry positions as text: "Book 1",
 * "2, Dramatized Adaptation", "1.5", and a compilation's "1-3". The
 * provider's answer carries the position as the number it stands for, so
 * the matching (#409) can order a book in its series; a position that is
 * not one number is null, never guessed — the library's own series link
 * keeps the text it was given (#404), and this cleaning is only for the
 * provider's answer.
 */

/**
 * The number stands alone after an optional "Book"/"#" prefix, at the
 * start of the value, followed by the end, a comma or whitespace — the
 * shapes the issue names ("Book 1", "2, Dramatized Adaptation"). A value
 * whose number runs on into something else ("1-3", "Part II") is not one
 * number and answers null; the prefix is what lets "Book 1" clean to 1
 * the way the bare "1" does.
 */
const POSITION_PATTERN = /^(?:(?:book|#)\s*)?(\d+(?:\.\d+)?)(?=$|[,\s])/i;

export function parseSeriesPosition(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const match = POSITION_PATTERN.exec(value.trim());
  if (match === null) return null;
  const sequence = Number(match[1]);
  return Number.isFinite(sequence) ? sequence : null;
}