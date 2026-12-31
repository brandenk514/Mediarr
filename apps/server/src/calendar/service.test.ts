import { describe, expect, it, vi } from 'vitest';
import type { TvCalendarEpisodeRow } from '@mediarr/module-tv';
import { createCalendarService } from './service.js';
import type { CalendarItemSource } from './store.js';
import type {
  CalendarBookRow,
  CalendarBookWorkRow,
  CalendarMovieRow,
  CalendarMusicRow,
} from './items.js';

const NOW = new Date('2026-12-29T12:00:00.000Z');
const START = new Date('2026-12-01T00:00:00.000Z');
const END = new Date('2027-01-31T23:59:59.999Z');

function episodeRow(overrides: Partial<TvCalendarEpisodeRow> = {}): TvCalendarEpisodeRow {
  return {
    episodeId: 'ep-1',
    seriesId: 'series-1',
    seriesTitle: 'Sherlock Holmes',
    seasonNumber: 1,
    episodeNumber: '10',
    title: 'The Empty House',
    airDate: new Date('2027-01-01T00:00:00.000Z'),
    stillUrl: null,
    monitored: true,
    mediaItemId: null,
    filePath: null,
    libraryFileGone: false,
    quality: null,
    seriesPosterUrl: null,
    seriesBackdropPath: null,
    seriesCoverVersion: null,
    seriesBackdropVersion: null,
    ...overrides,
  };
}

function movieRow(overrides: Partial<CalendarMovieRow> = {}): CalendarMovieRow {
  return {
    id: 'movie-1',
    coverVersion: null,
    title: 'Dune',
    posterUrl: null,
    monitored: true,
    theatricalReleaseDate: '2027-01-15',
    digitalReleaseDate: null,
    physicalReleaseDate: null,
    year: null,
    hasFile: false,
    ...overrides,
  };
}

function albumRow(overrides: Partial<CalendarMusicRow> = {}): CalendarMusicRow {
  return {
    id: 'album-1',
    title: 'The Planets',
    artistName: 'Gustav Holst',
    firstReleaseDate: '2027-01-01',
    firstReleasePrecision: 'day',
    hasFile: false,
    missing: true,
    ...overrides,
  };
}

function editionRow(overrides: Partial<CalendarBookRow> = {}): CalendarBookRow {
  return {
    editionId: 'edition-1',
    bookId: 'book-1',
    title: 'Moby-Dick',
    authorName: 'Herman Melville',
    publishDate: '2027-01-01',
    publishPrecision: 'day',
    hasFile: false,
    missing: true,
    ...overrides,
  };
}

/** A tracked book without editions, carrying the work-level date (#596 review). */
function bookWorkRow(overrides: Partial<CalendarBookWorkRow> = {}): CalendarBookWorkRow {
  return {
    bookId: 'book-2',
    title: 'The Silmarillion',
    authorName: 'J. R. R. Tolkien',
    publishDate: '2027-01-10',
    publishPrecision: 'day',
    missing: true,
    ...overrides,
  };
}

interface FakeCalls {
  tv: Array<[Date, Date]>;
  movies: Array<[string, string]>;
  albums: Array<[string, string]>;
  editions: Array<[string, string]>;
  bookWorks: Array<[string, string]>;
}

function fakeSource(
  rows: {
    episodes?: TvCalendarEpisodeRow[];
    movies?: CalendarMovieRow[];
    albums?: CalendarMusicRow[];
    editions?: CalendarBookRow[];
    bookWorks?: CalendarBookWorkRow[];
    hidden?: string[];
  } = {},
): CalendarItemSource & { calls: FakeCalls } {
  const calls: FakeCalls = { tv: [], movies: [], albums: [], editions: [], bookWorks: [] };
  return {
    calls,
    listTvEpisodesInWindow: vi.fn(async (start: Date, end: Date) => {
      calls.tv.push([start, end]);
      return rows.episodes ?? [];
    }),
    listCalendarMovies: vi.fn(async (startDay: string, endDay: string) => {
      calls.movies.push([startDay, endDay]);
      return rows.movies ?? [];
    }),
    listCalendarAlbums: vi.fn(async (startDay: string, endDay: string) => {
      calls.albums.push([startDay, endDay]);
      return rows.albums ?? [];
    }),
    listCalendarEditions: vi.fn(async (startDay: string, endDay: string) => {
      calls.editions.push([startDay, endDay]);
      return rows.editions ?? [];
    }),
    listCalendarBooksWithoutEditions: vi.fn(async (startDay: string, endDay: string) => {
      calls.bookWorks.push([startDay, endDay]);
      return rows.bookWorks ?? [];
    }),
    getHiddenModules: vi.fn(async () => rows.hidden ?? []),
  };
}

function build(source: CalendarItemSource, mediaType: null | 'tv' | 'movie' | 'music' | 'book') {
  return createCalendarService(source).buildItems({ start: START, end: END, mediaType, now: NOW });
}

describe('createCalendarService (#596)', () => {
  it('composes the four types into one list ordered by date', async () => {
    const source = fakeSource({
      episodes: [episodeRow({ airDate: new Date('2027-01-20T00:00:00.000Z') })],
      movies: [movieRow()],
      albums: [albumRow()],
      editions: [editionRow()],
    });
    const items = await build(source, null);

    expect(items.map((item) => `${item.date}/${item.mediaType}`)).toEqual([
      '2027-01-01/music',
      '2027-01-01/book',
      '2027-01-15/movie',
      '2027-01-20/tv',
    ]);
    // The window reaches every type as day bounds on the date columns.
    expect(source.calls.movies).toEqual([['2026-12-01', '2027-01-31']]);
    expect(source.calls.tv).toEqual([[START, END]]);
  });

  it('keeps the TV calendar order inside the TV group (parity with #102)', async () => {
    // The TV route orders by air date, then series title, then episode id;
    // the unified list must not reorder within the type.
    const source = fakeSource({
      episodes: [
        episodeRow({ episodeId: 'ep-b', seriesTitle: 'Aardvark', airDate: new Date('2027-01-02T00:00:00.000Z') }),
        episodeRow({ episodeId: 'ep-a', seriesTitle: 'Zebra', airDate: new Date('2027-01-02T00:00:00.000Z') }),
        episodeRow({ episodeId: 'ep-c', seriesTitle: 'Aardvark', seasonNumber: 2, episodeNumber: '1', airDate: new Date('2027-01-01T00:00:00.000Z') }),
      ],
    });
    const items = await build(source, 'tv');

    expect(items.map((item) => item.id)).toEqual(['ep-c', 'ep-b', 'ep-a']);
  });

  it('narrows to one media type and skips the other queries', async () => {
    const source = fakeSource({ episodes: [episodeRow()], movies: [movieRow()] });
    const items = await build(source, 'movie');

    expect(items.map((item) => item.mediaType)).toEqual(['movie']);
    expect(source.calls.tv).toEqual([]);
    expect(source.calls.albums).toEqual([]);
    expect(source.calls.editions).toEqual([]);
  });

  it('drops hidden modules from the list (#166)', async () => {
    const source = fakeSource({
      episodes: [episodeRow()],
      albums: [albumRow()],
      editions: [editionRow()],
      hidden: ['music', 'books'],
    });
    const items = await build(source, null);

    expect(items.map((item) => item.mediaType)).toEqual(['tv']);
    expect(source.calls.albums).toEqual([]);
    expect(source.calls.editions).toEqual([]);
  });

  it('answers an empty library with an empty list, having asked everything', async () => {
    const source = fakeSource();
    const items = await build(source, null);

    expect(items).toEqual([]);
    expect(source.calls.tv).toHaveLength(1);
    expect(source.calls.movies).toHaveLength(1);
    expect(source.calls.albums).toHaveLength(1);
    expect(source.calls.editions).toHaveLength(1);
    expect(source.calls.bookWorks).toHaveLength(1);
  });

  it('lets a narrowed query for a hidden type answer empty', async () => {
    const source = fakeSource({ albums: [albumRow()], hidden: ['music'] });
    const items = await build(source, 'music');

    expect(items).toEqual([]);
    expect(source.calls.albums).toEqual([]);
  });
});

describe('createCalendarService — books without editions (#596 review)', () => {
  it('places a work-matched book on its work-level publish date', async () => {
    // The refresh stores the work's publish date on the book itself when no
    // edition carries one (#596 review); the calendar shows it under the
    // book's own id, with no edition behind it.
    const source = fakeSource({ bookWorks: [bookWorkRow()] });
    const items = await build(source, 'book');

    expect(items.map((item) => [item.date, item.id, item.status])).toEqual([
      ['2027-01-10', 'book-2', 'not_out_yet'],
    ]);
    // The book-work query rides the book window, as the editions do.
    expect(source.calls.bookWorks).toEqual([['2026-12-01', '2027-01-31']]);
  });

  it('asks for book works only when the book type is wanted', async () => {
    const source = fakeSource({ bookWorks: [bookWorkRow()] });
    await build(source, 'movie');

    expect(source.calls.bookWorks).toEqual([]);
  });
});