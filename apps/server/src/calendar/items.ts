import { movieIsReleased, utcToday } from '@mediarr/module-movies';
import {
  hasFile as tvEpisodeHasFile,
  seriesArtworkUrls,
  type TvCalendarEpisodeRow,
} from '@mediarr/module-tv';
import { artworkUrl } from '@mediarr/shared';
import type {
  CalendarItemDto,
  CalendarItemStatus,
  CalendarMediaType,
  CalendarMovieReleaseDateType,
} from '@mediarr/shared';

/**
 * The cross-module calendar's item mappers (#596): store rows to calendar
 * entries, with the status rule the design decision on the issue records:
 *
 *  1. the library holds it (the module's has-file rule, #638) → in_library;
 *  2. its date has not arrived → not_out_yet;
 *  3. the module's missing rule (#510) wants it → missing;
 *  4. otherwise the entry is left out of the list — a movie past its date
 *     the released rule (#519) does not count as released yet, an edition
 *     whose book already sits in the library on another edition: none of
 *     these is something the calendar can honestly show as wanted. One
 *     exception the review added (#596): a TV special the wanted sweep
 *     leaves out (#297) but the TV calendar (#102) lists stays, as
 *     `untracked`, instead of dropping what the module's own calendar
 *     shows.
 *
 * Pure functions over fetched rows: the SQL lives in store.ts, the rule
 * decisions here, so both are testable without a live Postgres.
 */

/** A movie row as the calendar's movie query selects it (#519's inputs). */
export interface CalendarMovieRow {
  id: string;
  title: string;
  posterUrl: string | null;
  /** The picture from the movie's folder (#644), when TMDB has none. */
  coverVersion: string | null;
  monitored: boolean;
  theatricalReleaseDate: string | null;
  digitalReleaseDate: string | null;
  physicalReleaseDate: string | null;
  year: number | null;
  /** The movies module's has-file rule as a per-row boolean (#638). */
  hasFile: boolean;
}

/** An album row as the calendar's music query selects it (#596's dates). */
export interface CalendarMusicRow {
  id: string;
  title: string;
  artistName: string;
  firstReleaseDate: string | null;
  firstReleasePrecision: string | null;
  /** The music module's album-level has-file rule (#638). */
  hasFile: boolean;
  /** The music module's missing-album rule (#510). */
  missing: boolean;
}

/** An edition row as the calendar's books query selects it (#596's dates). */
export interface CalendarBookRow {
  editionId: string;
  bookId: string;
  title: string;
  authorName: string;
  publishDate: string | null;
  publishPrecision: string | null;
  /** The books module's edition-level has-file rule (#638). */
  hasFile: boolean;
  /** The books module's missing-book rule (#510). */
  missing: boolean;
}

/**
 * A tracked book without any edition row as the calendar's books query
 * selects it (#596 review): the metadata refresh stores the work's publish
 * date on the book itself when no edition carries one — the books `add_book`
 * creates land here until an edition arrives. The entry's id is the book's
 * own id, the only id such a book has.
 */
export interface CalendarBookWorkRow {
  bookId: string;
  title: string;
  authorName: string;
  publishDate: string | null;
  publishPrecision: string | null;
  /** The books module's missing-book rule (#510) at the book level. */
  missing: boolean;
}

function emptyItem(
  mediaType: CalendarMediaType,
  id: string,
  title: string,
  date: string,
  status: CalendarItemStatus,
): CalendarItemDto {
  return {
    mediaType,
    id,
    title,
    date,
    status,
    seriesTitle: null,
    seriesId: null,
    seasonNumber: null,
    episodeNumber: null,
    stillUrl: null,
    seriesPosterUrl: null,
    seriesBackdropUrl: null,
    posterUrl: null,
    releaseDateType: null,
    artistName: null,
    bookId: null,
    authorName: null,
  };
}

/**
 * A tracked episode as a calendar entry. The population is the TV module's
 * own (#102): specials and file-less unmonitored rows arrive from the
 * store. An episode the missing rule cannot claim — an aired special the
 * wanted sweep leaves out (#297) — stays as `untracked` (#596 review)
 * rather than dropping what the TV calendar lists; an unmonitored aired
 * episode without a file can only reach the mapper from a source outside
 * the store's window query, and gets the same honest answer.
 */
export function toTvCalendarItem(row: TvCalendarEpisodeRow, now: Date): CalendarItemDto | null {
  const status: CalendarItemStatus = tvEpisodeHasFile(row)
    ? 'in_library'
    : row.airDate.getTime() > now.getTime()
      ? 'not_out_yet'
      : row.monitored && row.seasonNumber !== 0
        ? 'missing'
        : 'untracked';
  return {
    ...emptyItem(
      'tv',
      row.episodeId,
      row.title ?? row.seriesTitle,
      row.airDate.toISOString().slice(0, 10),
      status,
    ),
    seriesTitle: row.seriesTitle,
    // The series the episode belongs to (#596 review): the calendar page
    // groups episodes by it, and two series may share a title.
    seriesId: row.seriesId,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    stillUrl: row.stillUrl,
    // The series' artwork, as the missing list (#593) carries it — an
    // episode without a still shows its series' poster (#596 review).
    ...seriesArtworkUrls(row),
  };
}

/**
 * A tracked movie as one calendar entry per release date in the window
 * (#596 review): the earliest date alone hid the digital and physical
 * releases, so every date the row carries inside the window gets its own
 * entry with its `releaseDateType` — the movie's id repeats across them.
 * An entry without a date in the window, and a past date the released rule
 * (#519) does not count as released yet while the movie has no file, are
 * left out — the movie's own missing list owns that state.
 */
export function toMovieCalendarItems(
  row: CalendarMovieRow,
  now: Date,
  window: { startDay: string; endDay: string },
): CalendarItemDto[] {
  const candidates: Array<[CalendarMovieReleaseDateType, string | null]> = [
    ['theatrical', row.theatricalReleaseDate],
    ['digital', row.digitalReleaseDate],
    ['physical', row.physicalReleaseDate],
  ];
  const items: CalendarItemDto[] = [];
  for (const [releaseDateType, date] of candidates) {
    // The store fetches a movie when ANY of its dates lands in the window;
    // the mapper keeps only the dates that do (#596 review), so a movie
    // whose physical release falls outside a January window does not get a
    // January entry for it.
    if (date === null || date < window.startDay || date > window.endDay) {
      continue;
    }
    const status: CalendarItemStatus | null = row.hasFile
      ? 'in_library'
      : date > utcToday(now)
        ? 'not_out_yet'
        : row.monitored && movieIsReleased(row, now)
          ? 'missing'
          : null;
    if (status === null) {
      continue;
    }
    items.push({
      ...emptyItem('movie', row.id, row.title, date, status),
      posterUrl: row.posterUrl ?? artworkUrl('movie', row.id, 'cover', row.coverVersion),
      releaseDateType,
    });
  }
  return items;
}

/**
 * A tracked album as a calendar entry, or null. The store selects only
 * day-precision dates (#596 leaves month and year out of the calendar);
 * the mapper re-checks the precision so a row from any other source is
 * never placed on a guessed day.
 */
export function toMusicCalendarItem(row: CalendarMusicRow, now: Date): CalendarItemDto | null {
  if (row.firstReleasePrecision !== 'day' || row.firstReleaseDate === null) {
    return null;
  }
  const status: CalendarItemStatus | null = row.hasFile
    ? 'in_library'
    : row.firstReleaseDate > utcToday(now)
      ? 'not_out_yet'
      : row.missing
        ? 'missing'
        : null;
  if (status === null) {
    return null;
  }
  return {
    ...emptyItem('music', row.id, row.title, row.firstReleaseDate, status),
    artistName: row.artistName,
  };
}

/** A tracked edition as a calendar entry, or null — the same rules as an album's. */
export function toBookCalendarItem(row: CalendarBookRow, now: Date): CalendarItemDto | null {
  if (row.publishPrecision !== 'day' || row.publishDate === null) {
    return null;
  }
  const status: CalendarItemStatus | null = row.hasFile
    ? 'in_library'
    : row.publishDate > utcToday(now)
      ? 'not_out_yet'
      : row.missing
        ? 'missing'
        : null;
  if (status === null) {
    return null;
  }
  return {
    ...emptyItem('book', row.editionId, row.title, row.publishDate, status),
    bookId: row.bookId,
    authorName: row.authorName,
  };
}

/**
 * A tracked book without editions as a calendar entry, or null (#596
 * review): the work-level publish date the refresh stored on the book
 * itself. A book without editions cannot hold a file (#638's files ride
 * the editions), so there is no in_library state here — only not_out_yet
 * and missing.
 */
export function toBookWorkCalendarItem(
  row: CalendarBookWorkRow,
  now: Date,
): CalendarItemDto | null {
  if (row.publishPrecision !== 'day' || row.publishDate === null) {
    return null;
  }
  const status: CalendarItemStatus | null =
    row.publishDate > utcToday(now) ? 'not_out_yet' : row.missing ? 'missing' : null;
  if (status === null) {
    return null;
  }
  return {
    ...emptyItem('book', row.bookId, row.title, row.publishDate, status),
    bookId: row.bookId,
    authorName: row.authorName,
  };
}