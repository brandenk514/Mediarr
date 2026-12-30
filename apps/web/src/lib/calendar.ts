import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { CalendarItemDto, CalendarMediaType, WantedModule } from '@mediarr/shared';
import { seasonAddress, titleAddress } from './titles';

/**
 * The days and entries of the calendar page (#597). A release belongs to a
 * calendar day, not to a moment: days are "2026-12-29" everywhere, and only
 * "today" depends on the user's time zone. That way no release moves.
 */

/** Four whole weeks, from Sunday to Saturday. */
export const WINDOW_DAYS = 28;

const MS_PER_DAY = 86_400_000;

/** The day it is for the user, in their own time zone. */
export function localDay(moment: Date): string {
  const month = String(moment.getMonth() + 1).padStart(2, '0');
  const day = String(moment.getDate()).padStart(2, '0');
  return `${moment.getFullYear()}-${month}-${day}`;
}

// Counted in UTC, where every day has 24 hours.
const atMidnight = (day: string) => new Date(`${day}T00:00:00Z`);

export function addDays(day: string, days: number): string {
  return new Date(atMidnight(day).getTime() + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** The Sunday that the day's week starts with. */
export function weekStart(day: string): string {
  return addDays(day, -atMidnight(day).getUTCDay());
}

/** A day from the address: null unless it is a real one, within reach of the calendar. */
export function parseDay(value: string | null): string | null {
  if (value === null || !/^(19|20|21)\d\d-\d\d-\d\d$/.test(value)) return null;
  const date = atMidnight(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

/** The media types in the order of the navigation, with the module each belongs to. */
export const CALENDAR_TYPES = [
  { type: 'tv', module: 'tv' },
  { type: 'movie', module: 'movies' },
  { type: 'music', module: 'music' },
  { type: 'book', module: 'books' },
] as const satisfies { type: CalendarMediaType; module: WantedModule }[];

const KIND = { tv: 'series', movie: 'movie', music: 'album', book: 'book' } as const;
const MODULE = { tv: 'tv', movie: 'movies', music: 'music', book: 'books' } as const;

/** What comes out of one title on one day. */
export interface Release {
  /** Unique within its day. */
  key: string;
  date: string;
  kind: (typeof KIND)[CalendarMediaType];
  module: WantedModule;
  /** What its button gets: an episode, a movie, an album or a book. */
  getId: string;
  title: string;
  to: string;
  status: CalendarItemDto['status'];
  /** Wide artwork, and the poster that stands in for it. */
  artwork: string | null;
  poster: string | null;
  /** The episodes of a series, or the dates or editions that fall on this day. */
  items: CalendarItemDto[];
}

/** What plays when a release comes out; null when that is no video. */
export function videoType(kind: Release['kind']): 'episode' | 'movie' | null {
  if (kind === 'series') return 'episode';
  return kind === 'movie' ? 'movie' : null;
}

/** One edition in the library is enough; one episode is not. */
const STATUS_ORDER = {
  episodes: ['missing', 'not_out_yet', 'untracked', 'in_library'],
  title: ['in_library', 'not_out_yet', 'missing', 'untracked'],
} as const;

function toRelease(key: string, first: CalendarItemDto, items: CalendarItemDto[]): Release {
  const { mediaType } = first;
  const isTv = mediaType === 'tv';
  const titleId = (isTv ? first.seriesId : first.bookId) ?? first.id;
  const order = isTv ? STATUS_ORDER.episodes : STATUS_ORDER.title;
  return {
    key,
    date: first.date,
    kind: KIND[mediaType],
    module: MODULE[mediaType],
    getId: isTv ? first.id : titleId,
    title: first.seriesTitle ?? first.title,
    to: isTv
      ? seasonAddress(titleId, first.seasonNumber ?? 1)
      : titleAddress(KIND[mediaType], titleId),
    status: order.find((status) => items.some((item) => item.status === status)) ?? first.status,
    artwork: first.seriesBackdropUrl ?? first.stillUrl,
    poster: first.seriesPosterUrl ?? first.posterUrl,
    items,
  };
}

/** By season, with the specials last, then by number. That is text: "10", or "5-6" for two in one. */
function byEpisode(a: CalendarItemDto, b: CalendarItemDto): number {
  const season = ({ seasonNumber }: CalendarItemDto) => seasonNumber || Number.MAX_SAFE_INTEGER;
  return (
    season(a) - season(b) ||
    (a.episodeNumber ?? '').localeCompare(b.episodeNumber ?? '', 'en', { numeric: true })
  );
}

/**
 * The releases of each day, in the order of the API. It answers one entry per
 * episode, per edition of a book and per release date of a movie; here the
 * entries of one title share a release. Only the episodes of a series are
 * sorted again: the API has those of one day by their id, which is random.
 */
export function releasesByDay(items: CalendarItemDto[]): Map<string, Release[]> {
  const days = new Map<string, Map<string, CalendarItemDto[]>>();
  for (const item of items) {
    const day = days.get(item.date) ?? new Map<string, CalendarItemDto[]>();
    days.set(item.date, day);
    const key = `${item.mediaType}:${item.seriesId ?? item.bookId ?? item.id}`;
    day.set(key, [...(day.get(key) ?? []), item]);
  }
  return new Map(
    [...days].map(([date, titles]) => [
      date,
      [...titles].flatMap(([key, entries]) => {
        const sorted = entries[0]?.mediaType === 'tv' ? [...entries].sort(byEpisode) : entries;
        const [first] = sorted;
        return first === undefined ? [] : [toRelease(key, first, sorted)];
      }),
    ]),
  );
}

/** The same with every episode by itself, since each has a state and a button of its own. */
export function separateEpisodes(releases: Release[]): Release[] {
  return releases.flatMap((release) =>
    release.kind === 'series'
      ? release.items.map((item) => toRelease(item.id, item, [item]))
      : [release],
  );
}

/** The day to show below the calendar at first: today, else the next with a release, else the last. */
export function firstDayToShow(days: string[], today: string): string | undefined {
  const sorted = [...days].sort();
  return sorted.find((day) => day >= today) ?? sorted.at(-1);
}

type CalendarView = 'month' | 'list';

/** The weeks, the media type and the view: in the address, so that a reload keeps them. */
export function useCalendarChoice(thisWeek: string) {
  const [params, setParams] = useSearchParams();
  // The grid needs more width than a phone has.
  const [usualView] = useState<CalendarView>(() =>
    window.matchMedia?.('(max-width: 43.75rem)').matches ? 'list' : 'month',
  );
  const from = parseDay(params.get('from'));
  const view = params.get('view');

  /** What shows anyway stays out of the address. */
  function set(name: 'from' | 'type' | 'view', value: string, usual: string) {
    setParams((current) => {
      const updated = new URLSearchParams(current);
      if (value === usual) updated.delete(name);
      else updated.set(name, value);
      return updated;
    });
  }

  return {
    /** The Sunday that the four weeks start with. */
    start: from === null ? thisWeek : weekStart(from),
    setStart: (day: string) => set('from', day, thisWeek),
    /** Not checked: the type may be hidden, or not exist. */
    type: params.get('type'),
    setType: (type: CalendarMediaType | 'all') => set('type', type, 'all'),
    view: view === 'month' || view === 'list' ? view : usualView,
    setView: (next: CalendarView) => set('view', next, usualView),
  };
}
