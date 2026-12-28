/** Outside the years 1 to 9999, Postgres does not take the dates JavaScript writes. */
const MIN_TIME = Date.parse('0001-01-01T00:00:00Z');
const MAX_TIME = Date.parse('9999-12-31T00:00:00Z');

/**
 * A file's modification time as it is stored, cut to milliseconds; a date that
 * cannot be stored becomes 1970. The scanner (#637) and whatever compares files
 * with its rows (#605) must agree on it, or a file looks changed forever. Takes
 * the stats with `bigint: true`: the others are rounded.
 */
export function storedModifiedAt({ mtimeMs }: { mtimeMs: bigint }): Date {
  const time = Number(mtimeMs);
  return new Date(time >= MIN_TIME && time <= MAX_TIME ? time : 0);
}
