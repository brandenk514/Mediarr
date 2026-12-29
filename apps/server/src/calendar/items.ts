import { movieIsReleased, utcToday } from '@mediarr/module-movies';
import { hasFile as tvEpisodeHasFile, type TvCalendarEpisodeRow } from '@mediarr/module-tv';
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
 *     the released rule (#519) does not count as released yet, a TV
 *     special nobody monitors, an edition whose book already sits in the
 *     library on another edition: none of these is something the calendar
 *     can honestly show as wanted.
 *
 * Pure functions over fetched rows: the SQL lives in store.ts, the rule
 * decisions here, so both are testable without a live Postgres.
 */

/** A movie row as the calendar's movie query selects it (#519's inputs). */
export interface CalendarMovieRow {
  id: string;
  title: string;
  posterUrl: string | null;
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
 * The date a movie's entry sits on: the earliest of its three #519
 * release dates, ties going theatrical > digital > physical — the cinema
 * date is the release, the others are availability. Null when TMDB knows
 * no date at all: such a movie has no day to be placed on, and the
 * calendar leaves it out rather than guessing one.
 */
export function calendarMovieReleaseDate(
  row: Pick<
    CalendarMovieRow,
    'theatricalReleaseDate' | 'digitalReleaseDate' | 'physicalReleaseDate'
  >,
): { date: string; releaseDateType: CalendarMovieReleaseDateType } | null {
  const candidates: Array<[CalendarMovieReleaseDateType, string | null]> = [
    ['theatrical', row.theatricalReleaseDate],
    ['digital', row.digitalReleaseDate],
    ['physical', row.physicalReleaseDate],
  ];
  let best: { date: string; releaseDateType: CalendarMovieReleaseDateType } | null = null;
  for (const [releaseDateType, value] of candidates) {
    // Strictly-earlier keeps the first type on a tie: cinema before
    // digital before physical, the order the candidates are listed in.
    if (value !== null && (best === null || value < best.date)) {
      best = { date: value, releaseDateType };
    }
  }
  return best;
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
    seasonNumber: null,
    episodeNumber: null,
    stillUrl: null,
    posterUrl: null,
    releaseDateType: null,
    artistName: null,
    bookId: null,
    authorName: null,
  };
}

/**
 * A tracked episode as a calendar entry, or null when the status rule
 * leaves it out. The population is the TV module's own (#102): specials
 * and file-less unmonitored rows arrive from the store and are dropped
 * here, the way the missing rule (#510) drops them.
 */
export function toTvCalendarItem(row: TvCalendarEpisodeRow, now: Date): CalendarItemDto | null {
  const status: CalendarItemStatus | null = tvEpisodeHasFile(row)
    ? 'in_library'
    : row.airDate.getTime() > now.getTime()
      ? 'not_out_yet'
      : row.monitored && row.seasonNumber !== 0 && row.airDate.getTime() < now.getTime()
        ? 'missing'
        : null;
  if (status === null) {
    return null;
  }
  return {
    ...emptyItem('tv', row.episodeId, row.title ?? row.seriesTitle, row.airDate.toISOString().slice(0, 10), status),
    seriesTitle: row.seriesTitle,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    stillUrl: row.stillUrl,
  };
}

/**
 * A tracked movie as a calendar entry, or null: no release date at all
 * means no day to place it on, and a date the released rule (#519) does
 * not count as released yet while it has no file is not something the
 * calendar wants — the movie's own missing list owns that state.
 */
export function toMovieCalendarItem(row: CalendarMovieRow, now: Date): CalendarItemDto | null {
  const release = calendarMovieReleaseDate(row);
  if (release === null) {
    return null;
  }
  const status: CalendarItemStatus | null = row.hasFile
    ? 'in_library'
    : release.date > utcToday(now)
      ? 'not_out_yet'
      : row.monitored && movieIsReleased(row, now)
        ? 'missing'
        : null;
  if (status === null) {
    return null;
  }
  return {
    ...emptyItem('movie', row.id, row.title, release.date, status),
    posterUrl: row.posterUrl,
    releaseDateType: release.releaseDateType,
  };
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