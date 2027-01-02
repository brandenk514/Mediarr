/** What a library scan says about one audio file of a book (#637). */
export interface AudiobookTimelineFile {
  firstSeenAt: Date;
  /** Set when the last scan that completed did not find the file. */
  missingSince: Date | null;
  /** Set when a second one did not find it either. */
  goneAt: Date | null;
}

/**
 * The audio files that take up time in a book. The scan lays out the chapters
 * and the length by them, and the player the files (#418): places that people
 * saved count from the start of the book, so both must go by the same ones.
 *
 * A file that only one scan missed keeps its place, as it counts as a file
 * everywhere else (`audiobookHasFile`): without it, every saved place behind it
 * would be a wrong one until it is back. But when the book got a new file since,
 * that one took its place, as when many files were made into one.
 */
export function audiobookTimelineFiles<T extends AudiobookTimelineFile>(files: readonly T[]): T[] {
  const present = files.filter(({ goneAt }) => goneAt === null);
  const found = present.filter(({ missingSince }) => missingSince === null);
  // Nothing at all was found: that is the drive, not the book.
  if (found.length === 0) return present;
  const newest = Math.max(...found.map(({ firstSeenAt }) => firstSeenAt.getTime()));
  return present.filter(({ missingSince }) => missingSince === null || newest < missingSince.getTime());
}
