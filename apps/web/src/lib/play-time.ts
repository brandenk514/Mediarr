import type { TFunction } from 'i18next';
import type { ProgressStateDto, ProgressTitleDto } from '@mediarr/shared';

/** "15:00", or "1:02:09" from an hour on. */
export function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = String(total % 60).padStart(2, '0');
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours === 0
    ? `${minutes}:${seconds}`
    : `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`;
}

/** "12 min left" or "1 h 5 min left"; null when the length or the position is unknown. */
export function timeLeftText(
  t: TFunction,
  state: { positionMs: number | null; durationMs: number | null } | undefined,
): string | null {
  if (state === undefined || state.positionMs === null || state.durationMs === null) return null;
  const left = Math.max(1, Math.round((state.durationMs - state.positionMs) / 60_000));
  const hours = Math.floor(left / 60);
  const minutes = left % 60;
  if (hours === 0) return t('play.timeLeft', { minutes });
  return minutes === 0
    ? t('play.hoursLeft', { hours })
    : t('play.hoursAndMinutesLeft', { hours, minutes });
}

/** What the marks of a movie, an album or a book go by. */
export function markState(
  progress: ProgressTitleDto | undefined,
): (Pick<ProgressTitleDto, 'played' | 'notInterested' | 'hasFile'> & { isStarted: boolean }) | undefined {
  if (progress === undefined) return undefined;
  const { played, notInterested, hasFile } = progress;
  return { played, notInterested, hasFile, isStarted: isStarted(progress) };
}

/** In the middle of it. The place in a book alone does not say so: it is kept until the last page. */
export function isStarted({
  positionMs,
  progress,
}: Pick<ProgressStateDto, 'positionMs' | 'progress'>): boolean {
  return positionMs !== null || progress !== null;
}
