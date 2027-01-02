/**
 * Several files as one book (issue #418). The scan lays out the chapters by the
 * same rule (`modules/audiobooks/src/reading/chapters.ts`): each file begins
 * where the one before it ends, and one of unknown length takes up no time.
 */

export interface AudiobookPart {
  /** In the whole book. */
  startMs: number;
  durationMs: number | null;
}

export function layOutParts(durations: readonly (number | null)[]): {
  parts: AudiobookPart[];
  /** Null while the length of a file is unknown, as the scan has it. */
  durationMs: number | null;
} {
  let startMs = 0;
  const parts = durations.map((durationMs) => {
    const part = { startMs, durationMs };
    startMs += durationMs ?? 0;
    return part;
  });
  return { parts, durationMs: durations.includes(null) ? null : startMs };
}

/** Which file holds a place in the book, and where in that file it is. */
export function partAt(
  parts: readonly AudiobookPart[],
  positionMs: number,
): { index: number; withinMs: number } {
  const index = parts.findIndex(
    ({ startMs, durationMs }) => durationMs !== null && positionMs < startMs + durationMs,
  );
  if (index >= 0) return { index, withinMs: positionMs - parts.at(index)!.startMs };
  // Past the end, such as after the book got shorter: the end of its last file.
  const last = parts.findLastIndex(({ durationMs }) => (durationMs ?? 0) > 0);
  // Nothing is known about any file, which is no reason not to try the first.
  if (last < 0) return { index: 0, withinMs: positionMs };
  return { index: last, withinMs: parts.at(last)!.durationMs! };
}
