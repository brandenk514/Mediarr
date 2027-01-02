import type { ListeningSessionReport, ProgressStateDto } from '@mediarr/shared';

/** The rules of #607 for one title of one user. No database in here. */

/** From here on a title counts as played: the rest is mostly credits. */
export const PLAYED_FROM = 0.9;

/** From where on a title counts as played. */
export interface PlayedRule {
  /** From 0 to 1. */
  from: number;
  /** Also when no more than this is left. Until then the place is kept; with 0 it never is. */
  remainingMs: number;
}

const MOSTLY_CREDITS: PlayedRule = { from: PLAYED_FROM, remainingMs: 0 };

/** For a title whose length is not certain: only its user can say that it was played. */
export const NEVER_PLAYED: PlayedRule = { from: Infinity, remainingMs: 0 };

/** An audiobook has no credits worth skipping: its last 10 seconds, as in audiobookshelf (#417). */
export function audiobookRule(playedFromPercent: number | null): PlayedRule {
  return { from: (playedFromPercent ?? 100) / 100, remainingMs: 10_000 };
}

/** What `title_progress` holds for a title. */
export interface ProgressState {
  positionMs: number | null;
  durationMs: number | null;
  place: string | null;
  fraction: number | null;
  /**
   * At this position an audiobook counted as played when it was reported. One
   * that is listened to again has a position and `playedAt` too, but not this.
   */
  isEnded: boolean;
  playedAt: Date | null;
  recordedAt: Date;
}

/** Where a user is, as a player or reader tells it. */
export type Position =
  | { positionMs: number; durationMs: number | null }
  | { place: string; fraction: number };

const NOWHERE = {
  ...{ positionMs: null, durationMs: null, place: null, fraction: null },
  isEnded: false,
};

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

export function isPlayedAt(position: Position, rule: PlayedRule = MOSTLY_CREDITS): boolean {
  if ((fractionOf(position) ?? 0) >= rule.from) return true;
  // At the very start nothing was played, however short the title is.
  if ('place' in position || position.durationMs === null || position.positionMs === 0) return false;
  return isAtEnd(position.positionMs, position.durationMs, rule);
}

/** Whether no more is left than `remainingMs` of the rule. */
function isAtEnd(positionMs: number, durationMs: number | null, { remainingMs }: PlayedRule): boolean {
  return remainingMs > 0 && durationMs !== null && durationMs - positionMs <= remainingMs;
}

/** Whether there is nothing to come back to from a position that counts as played. */
function isOver(position: Position, rule: PlayedRule): boolean {
  // The last tenth of a book is no credits: whoever goes on reading comes back to it.
  if ('place' in position) return position.fraction >= 1;
  // Nor is the rest of an audiobook, which can be hours (#417).
  return rule.remainingMs === 0 || isAtEnd(position.positionMs, position.durationMs, rule);
}

/** Whether a title was played already, and not started again since. */
function isStillPlayed(state: ProgressState): boolean {
  return state.playedAt !== null && (!isInTheMiddle(state) || state.isEnded);
}

/** The state after an update; null when it is not newer than what is there. */
export function moveTo(
  before: ProgressState | null,
  position: Position,
  recordedAt: Date,
  rule: PlayedRule = MOSTLY_CREDITS,
): ProgressState | null {
  if (before !== null && recordedAt <= before.recordedAt) return null;
  const playedAt = before?.playedAt ?? null;
  if (isPlayedAt(position, rule)) {
    // A player goes on reporting through the credits, which is not playing it again.
    const isSameTime = before !== null && isStillPlayed(before);
    return {
      ...(isOver(position, rule)
        ? NOWHERE
        : // How far into a book its place is says the same.
          { ...NOWHERE, ...position, isEnded: 'positionMs' in position }),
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
  return { ...(before ?? NOWHERE), isEnded: false, playedAt: null, recordedAt: at };
}

/** As if it had never been started. The time counts, as in `markPlayed`. */
export function resetState(at: Date): ProgressState {
  return { ...NOWHERE, playedAt: null, recordedAt: at };
}

/** What `listening_sessions` holds, without whose it is (#417). */
export interface ListeningSession {
  startPositionMs: number;
  positionMs: number;
  listenedMs: number;
  deviceName: string | null;
  startedAt: Date;
  updatedAt: Date;
}

/** What a player tells about its session. Both times are never in the future. */
export type SessionReport = Omit<ListeningSessionReport, 'startedAt'> & { startedAt: Date };

/** The session after an update; null when there is nothing (new) to keep. */
export function continueSession(
  before: ListeningSession | null,
  report: SessionReport,
  position: { positionMs: number; durationMs: number | null },
  recordedAt: Date,
): ListeningSession | null {
  if (before !== null && recordedAt <= before.updatedAt) return null;
  const inside = (ms: number) => Math.min(ms, position.durationMs ?? ms);
  // The earliest: by a clock that is ahead, the start of an update that was sent
  // late comes out too late.
  const startedAt = new Date(
    Math.min(
      report.startedAt.getTime(),
      recordedAt.getTime(),
      before?.startedAt.getTime() ?? Infinity,
    ),
  );
  // Nobody listens for longer than the time that passed.
  const listenedMs = Math.min(report.listenedMs, recordedAt.getTime() - startedAt.getTime());
  // Opened, but not played.
  if (before === null && listenedMs === 0) return null;
  return {
    startPositionMs: before?.startPositionMs ?? inside(report.startPositionMs),
    positionMs: inside(position.positionMs),
    listenedMs,
    deviceName: report.deviceName ?? before?.deviceName ?? null,
    startedAt,
    updatedAt: recordedAt,
  };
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
