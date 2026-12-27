import type { TvCalendarEpisodeDto, TvSeriesStatsDto } from '@mediarr/shared';

// Generic media helpers (#38) live in lib/media-helpers so the movie pages
// share them; re-exported here so the TV imports stay stable.
export {
  needsIdentifyLabel,
  posterInitial as seriesInitial,
  qualityBadgeText,
} from '../lib/media-helpers';

/**
 * Pure calendar/missing-UI logic for the TV page (issue #104), kept out of
 * the component so the window math and grouping are unit-testable — same
 * posture as settings-helpers.ts.
 */

/** The calendar shows a month-ish window; slice F can grow this into a grid. */
export const CALENDAR_WINDOW_DAYS = 30;

export interface CalendarWindow {
  start: string;
  end: string;
}

/** Local-timezone YYYY-MM-DD; the API treats date-only bounds as UTC days. */
export function toDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Shifts a YYYY-MM-DD date by `days`; the Date constructor normalizes overflow. */
export function shiftDateOnly(dateOnly: string, days: number): string {
  const [year = 1970, month = 1, day = 1] = dateOnly.split('-').map(Number);
  return toDateOnly(new Date(year, month - 1, day + days));
}

/**
 * The window is CALENDAR_WINDOW_DAYS days starting `daysFromToday` days from
 * today. Offset 0 means "now"; -30 means "the previous window".
 */
export function calendarWindow(daysFromToday: number, today: Date = new Date()): CalendarWindow {
  const start = shiftDateOnly(toDateOnly(today), daysFromToday);
  return { start, end: shiftDateOnly(start, CALENDAR_WINDOW_DAYS - 1) };
}

export interface EpisodeDayGroup {
  date: string;
  episodes: TvCalendarEpisodeDto[];
}

/** Groups episodes by their air date (UTC calendar day), dates ascending. */
export function groupEpisodesByDate(
  episodes: TvCalendarEpisodeDto[],
): EpisodeDayGroup[] {
  const byDate = new Map<string, TvCalendarEpisodeDto[]>();
  for (const episode of episodes) {
    const date = episode.airDate.slice(0, 10);
    const bucket = byDate.get(date);
    if (bucket) {
      bucket.push(episode);
    } else {
      byDate.set(date, [episode]);
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => ({ date, episodes: list }));
}

/** "S01E05"; multi-episode ranges pad per number ("5-6" → "E05-06"). */
export function formatSeasonEpisode(seasonNumber: number, episodeNumber: string): string {
  const padded = episodeNumber
    .split('-')
    .map((part) => (/^\d+$/.test(part) ? part.padStart(2, '0') : part))
    .join('-');
  return `S${String(seasonNumber).padStart(2, '0')}E${padded}`;
}

/**
 * Grid meta line (issue #124): files on disk over tracked episodes, the
 * Sonarr-style "23/30". The ranking that produced bestQuality lives on the
 * server (pickBestQuality); the grid only renders it.
 */
export function seriesFileCountLabel(stats: TvSeriesStatsDto): string {
  return `${stats.withFile}/${stats.total}`;
}

/**
 * Episode title in a row of facts. On a phone the fixed columns leave it no
 * room, so it takes a line of its own below them (#394).
 */
export const episodeTitleClass =
  'order-last w-full truncate text-zinc-200 sm:order-none sm:w-auto sm:flex-1';
