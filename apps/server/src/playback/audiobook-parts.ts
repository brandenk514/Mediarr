import { mergeAudiobookChapters } from '@mediarr/module-audiobooks';
import type { PlaybackSessionDto } from '@mediarr/shared';
import type { FileDetails } from '../library-details/details.js';
import type { AudiobookToPlay } from './store.js';

/**
 * Several files as one book (issue #418). The scan lays out the chapters by the
 * same rule (`modules/audiobooks/src/reading/chapters.ts`): each file begins
 * where the one before it ends, and one of unknown length takes up no time.
 */

type Audiobook = NonNullable<PlaybackSessionDto['audiobook']>;
export type AudiobookPart = Audiobook['parts'][number];

/** A file of the book, and what is inside it. */
export interface AudiobookPartFile {
  id: string;
  path: string;
  /** Null when it cannot be read. */
  details: FileDetails | null;
  /** The last scan did not find it, but did find others. */
  missing: boolean;
}

export function layOutParts(files: readonly AudiobookPartFile[]): {
  parts: AudiobookPart[];
  /** Null while the length of a file is unknown, as the scan has it. */
  durationMs: number | null;
} {
  let startMs = 0;
  const parts = files.map(({ id, details, missing }) => {
    const durationMs = details?.durationMs ?? null;
    const part = { id, startMs, durationMs, playable: details !== null && !missing };
    startMs += durationMs ?? 0;
    return part;
  });
  const isKnown = parts.every(({ durationMs }) => durationMs !== null);
  return { parts, durationMs: isKnown ? startMs : null };
}

/**
 * Which file holds a place in the book, and where in that file it is. Files that
 * do not say their length begin where the next one does. Whoever goes on from a
 * saved place, or from the start, gets those first; a chapter is never in them.
 */
export function partAt(
  parts: readonly AudiobookPart[],
  positionMs: number,
  isSaved = false,
): { index: number; withinMs: number } {
  const unsized = parts.findIndex(
    ({ startMs, durationMs, playable }) =>
      playable && durationMs === null && startMs === positionMs,
  );
  if (unsized >= 0 && (isSaved || positionMs === 0)) return { index: unsized, withinMs: 0 };
  const index = parts.findIndex(
    ({ startMs, durationMs }) => durationMs !== null && positionMs < startMs + durationMs,
  );
  if (index >= 0) return { index, withinMs: positionMs - parts.at(index)!.startMs };
  const last = parts.findLastIndex(({ durationMs }) => durationMs !== null);
  // Behind all that have a length, it can only be in one that does not say its own.
  const open = parts.findIndex((part, at) => at > last && part.playable);
  if (open >= 0) return { index: open, withinMs: positionMs - parts.at(open)!.startMs };
  // Nothing is known about any file, which is no reason not to try the first.
  if (last < 0) return { index: 0, withinMs: positionMs };
  // Past the end, such as after the book got shorter: the end of its last file.
  return { index: last, withinMs: parts.at(last)!.durationMs! };
}

/** A place in a file that the player names. Nowhere when the book has no such file. */
export function placeIn(
  parts: readonly AudiobookPart[],
  { id, positionMs }: { id: string; positionMs: number },
): { index: number; withinMs: number } {
  const index = parts.findIndex((part) => part.id === id);
  const durationMs = parts.find((part) => part.id === id)?.durationMs ?? Infinity;
  return { index: index < 0 ? parts.length : index, withinMs: Math.min(positionMs, durationMs) };
}

/** Those that the scan makes from the lengths of the files. */
const FROM_FILES: ReadonlySet<string | null> = new Set(['overdrive', 'embedded', 'file']);

/**
 * The chapters at their places among the parts. What is stored is from the last
 * scan, which may have known other lengths: it could not read a file, or one was
 * replaced since. Those of a sidecar or of a person are about the whole book.
 */
export function chaptersOf(
  { title, chapters: stored, chaptersLocked }: Omit<AudiobookToPlay, 'files'>,
  files: readonly AudiobookPartFile[],
): Audiobook['chapters'] {
  const asStored = stored.map(({ title: name, startMs, endMs }) => ({ title: name, startMs, endMs }));
  if (chaptersLocked || stored.some(({ source }) => !FROM_FILES.has(source))) return asStored;
  const merged = mergeAudiobookChapters(
    files.map(({ path, details }) => ({
      path,
      durationMs: details?.durationMs ?? null,
      embedded: details?.chapters ?? null,
      markers: details?.overdriveMarkers ?? null,
      tagTitle: details?.tags?.title ?? null,
    })),
    title,
  );
  if (merged === null) return asStored;
  const current = merged.chapters.map(({ title: name, startMs, endMs }) => ({
    ...{ title: name, startMs },
    endMs: endMs ?? startMs,
  }));
  const times = (chapters: Audiobook['chapters']) =>
    chapters.map(({ startMs, endMs }) => `${startMs}-${endMs}`).join();
  // The scan knows the book's folder too, and so the better titles.
  return times(current) === times(asStored) ? asStored : current;
}
