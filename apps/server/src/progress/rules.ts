import type { ProgressStateDto } from '@mediarr/shared';

/** The rules of #607 for one title of one user. No database in here. */

/** From here on a title counts as played: the rest is mostly credits. */
export const PLAYED_FROM = 0.9;

/** What `title_progress` holds for a title. */
export interface ProgressState {
  positionMs: number | null;
  durationMs: number | null;
  place: string | null;
  fraction: number | null;
  playedAt: Date | null;
  recordedAt: Date;
}

/** Where a user is, as a player or reader tells it. */
export type Position =
  | { positionMs: number; durationMs: number | null }
  | { place: string; fraction: number };

const NOWHERE = { positionMs: null, durationMs: null, place: null, fraction: null };

/** Near its end, a book counts as read, but the place in it is still there (#440). */
export function isInTheMiddle({ positionMs, place, fraction, playedAt }: ProgressState): boolean {
  if (positionMs !== null) return true;
  return place !== null && (playedAt === null || (fraction ?? 0) < PLAYED_FROM);
}

/** How much of the title is behind a position; null when its length is unknown. */
function fractionOf(position: Position): number | null {
  if ('place' in position) return Math.min(position.fraction, 1);
  const { positionMs, durationMs } = position;
  return durationMs === null ? null : Math.min(positionMs / durationMs, 1);
}

export function isPlayedAt(position: Position): boolean {
  return (fractionOf(position) ?? 0) >= PLAYED_FROM;
}

/** The state after an update; null when it is not newer than what is there. */
export function moveTo(
  before: ProgressState | null,
  position: Position,
  recordedAt: Date,
): ProgressState | null {
  if (before !== null && recordedAt <= before.recordedAt) return null;
  const playedAt = before?.playedAt ?? null;
  if (isPlayedAt(position)) {
    // A player goes on reporting through the credits, which is not playing it again.
    const isSameTime = before !== null && playedAt !== null && !isInTheMiddle(before);
    // The last tenth of a book is no credits: whoever goes on reading comes back to it.
    const isOver = !('place' in position) || position.fraction >= 1;
    return {
      ...(isOver ? NOWHERE : { ...NOWHERE, ...position }),
      playedAt: isSameTime ? playedAt : recordedAt,
      recordedAt,
    };
  }
  if ('place' in position) {
    const { place, fraction } = position;
    // Opened on the cover: nothing to come back to.
    if (fraction === 0) return { ...NOWHERE, playedAt, recordedAt };
    return { ...NOWHERE, place, fraction, playedAt, recordedAt };
  }
  if (position.positionMs === 0) return { ...NOWHERE, playedAt, recordedAt };
  const { positionMs, durationMs } = position;
  return { ...NOWHERE, positionMs, durationMs, playedAt, recordedAt };
}

/**
 * The state after marking by hand. Also when the title was marked like that
 * already, the time counts: an update from before must not undo the mark.
 */
export function markPlayed(
  before: ProgressState | null,
  played: boolean,
  at: Date,
): ProgressState {
  if (played) {
    const isPlayed = before !== null && before.playedAt !== null && !isInTheMiddle(before);
    return { ...NOWHERE, playedAt: isPlayed ? before.playedAt : at, recordedAt: at };
  }
  return { ...(before ?? NOWHERE), playedAt: null, recordedAt: at };
}

export function toStateDto(state: ProgressState | null): ProgressStateDto {
  if (state === null) {
    return { positionMs: null, durationMs: null, place: null, progress: null, played: false };
  }
  const { positionMs, durationMs, place, fraction, playedAt } = state;
  const reached = positionMs === null ? fraction : fractionOf({ positionMs, durationMs });
  const progress = isInTheMiddle(state) ? reached : null;
  return { positionMs, durationMs, place, progress, played: playedAt !== null };
}
