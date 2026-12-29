import type { CalendarMediaType, CalendarItemDto } from '@mediarr/shared';
import type { CalendarItemSource } from './store.js';
import {
  toBookCalendarItem,
  toBookWorkCalendarItem,
  toMovieCalendarItems,
  toMusicCalendarItem,
  toTvCalendarItem,
} from './items.js';

/**
 * The cross-module calendar (#596): composes the four per-type queries
 * into one ordered list, dropping the media types the owner hid (#166)
 * and the entries whose status rule leaves them out (items.ts).
 *
 * The order is date first, then a fixed media-type order (tv, movie,
 * music, book — the issue's enumeration), then the title each type is
 * listed under, then the id: TV entries keep the TV calendar's own order
 * inside their group (air date, series title, episode id), so filtering
 * the list to one type answers exactly what that module's route answers.
 */

/** The module id each media type is hidden under (#166's registry ids). */
const MODULE_BY_MEDIA_TYPE: Record<CalendarMediaType, string> = {
  tv: 'tv',
  movie: 'movies',
  music: 'music',
  book: 'books',
};

const MEDIA_TYPE_RANK: Record<CalendarMediaType, number> = {
  tv: 0,
  movie: 1,
  music: 2,
  book: 3,
};

export interface CalendarQuery {
  start: Date;
  end: Date;
  /** Null lists every visible type; one type narrows the list to it. */
  mediaType: CalendarMediaType | null;
  /** The evaluation day for the status rule; the route passes now. */
  now: Date;
}

export interface CalendarService {
  buildItems(query: CalendarQuery): Promise<CalendarItemDto[]>;
}

export function createCalendarService(source: CalendarItemSource): CalendarService {
  return {
    async buildItems(query) {
      const hidden = new Set(await source.getHiddenModules());
      const startDay = query.start.toISOString().slice(0, 10);
      const endDay = query.end.toISOString().slice(0, 10);
      const wants = (mediaType: CalendarMediaType): boolean =>
        (query.mediaType === null || query.mediaType === mediaType) &&
        // eslint-disable-next-line security/detect-object-injection -- the key is a CalendarMediaType union member this code chooses, never user input
        !hidden.has(MODULE_BY_MEDIA_TYPE[mediaType]);

      const [episodes, movies, albums, editions, bookWorks] = await Promise.all([
        wants('tv') ? source.listTvEpisodesInWindow(query.start, query.end) : Promise.resolve([]),
        wants('movie')
          ? source.listCalendarMovies(startDay, endDay)
          : Promise.resolve([]),
        wants('music')
          ? source.listCalendarAlbums(startDay, endDay)
          : Promise.resolve([]),
        wants('book')
          ? source.listCalendarEditions(startDay, endDay)
          : Promise.resolve([]),
        wants('book')
          ? source.listCalendarBooksWithoutEditions(startDay, endDay)
          : Promise.resolve([]),
      ]);

      const items = [
        ...episodes.map((row) => toTvCalendarItem(row, query.now)),
        // A movie answers one entry per release date in the window (#596
        // review), so its rows fan out into several entries.
        ...movies.flatMap((row) =>
          toMovieCalendarItems(row, query.now, { startDay, endDay }),
        ),
        ...albums.map((row) => toMusicCalendarItem(row, query.now)),
        ...editions.map((row) => toBookCalendarItem(row, query.now)),
        ...bookWorks.map((row) => toBookWorkCalendarItem(row, query.now)),
      ].filter((item): item is CalendarItemDto => item !== null);

      return items.sort((a, b) => {
        if (a.date !== b.date) {
          return a.date < b.date ? -1 : 1;
        }
        const rank = MEDIA_TYPE_RANK[a.mediaType] - MEDIA_TYPE_RANK[b.mediaType];
        if (rank !== 0) {
          return rank;
        }
        // The title each type is listed under: an episode under its series,
        // everything else under its own title.
        const titleA = a.mediaType === 'tv' ? (a.seriesTitle ?? a.title) : a.title;
        const titleB = b.mediaType === 'tv' ? (b.seriesTitle ?? b.title) : b.title;
        if (titleA !== titleB) {
          return titleA < titleB ? -1 : 1;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    },
  };
}