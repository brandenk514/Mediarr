import { describe, expect, it } from 'vitest';
import type { TvCalendarEpisodeRow } from '@mediarr/module-tv';
import {
  toBookCalendarItem,
  toBookWorkCalendarItem,
  toMovieCalendarItems,
  toMusicCalendarItem,
  toTvCalendarItem,
  type CalendarBookRow,
  type CalendarBookWorkRow,
  type CalendarMovieRow,
  type CalendarMusicRow,
} from './items.js';

const NOW = new Date('2026-12-29T12:00:00.000Z');
/** A window wide enough that the date's status rule, not the window, decides. */
const ANY_WINDOW = { startDay: '2000-01-01', endDay: '2099-12-31' };

function episodeRow(overrides: Partial<TvCalendarEpisodeRow> = {}): TvCalendarEpisodeRow {
  return {
    episodeId: 'ep-1',
    seriesId: 'series-1',
    seriesTitle: 'Sherlock Holmes',
    seasonNumber: 1,
    episodeNumber: '18',
    title: 'The Case of Harry Crocker',
    airDate: new Date('2026-12-20T00:00:00.000Z'),
    stillUrl: 'https://example/still.jpg',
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
    title: 'The Matrix',
    posterUrl: 'https://example/poster.jpg',
    monitored: true,
    theatricalReleaseDate: '1999-03-31',
    digitalReleaseDate: '1999-08-03',
    physicalReleaseDate: null,
    year: 1999,
    hasFile: false,
    ...overrides,
  };
}

function albumRow(overrides: Partial<CalendarMusicRow> = {}): CalendarMusicRow {
  return {
    id: 'album-1',
    title: 'Kind of Blue',
    artistName: 'Miles Davis',
    firstReleaseDate: '1959-08-17',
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

/** A tracked book without editions, as the calendar's book-work query selects it. */
function bookWorkRow(overrides: Partial<CalendarBookWorkRow> = {}): CalendarBookWorkRow {
  return {
    bookId: 'book-1',
    title: 'Moby-Dick',
    authorName: 'Herman Melville',
    publishDate: '2027-01-01',
    publishPrecision: 'day',
    missing: true,
    ...overrides,
  };
}

describe('toTvCalendarItem (#596 — the status rule)', () => {
  it('answers in_library for an episode with a file, whatever its date', () => {
    const item = toTvCalendarItem(
      episodeRow({
        mediaItemId: 'item-1',
        airDate: new Date('2027-06-01T00:00:00.000Z'),
      }),
      NOW,
    );
    expect(item?.status).toBe('in_library');
    expect(item?.mediaType).toBe('tv');
    expect(item?.date).toBe('2027-06-01');
    expect(item?.seriesTitle).toBe('Sherlock Holmes');
    expect(item?.seasonNumber).toBe(1);
    expect(item?.episodeNumber).toBe('18');
  });

  it('answers not_out_yet for an unaired episode', () => {
    const item = toTvCalendarItem(
      episodeRow({ airDate: new Date('2027-01-01T00:00:00.000Z') }),
      NOW,
    );
    expect(item?.status).toBe('not_out_yet');
  });

  it('answers missing for an aired, monitored episode without a file', () => {
    const item = toTvCalendarItem(episodeRow(), NOW);
    expect(item?.status).toBe('missing');
  });

  it('keeps an aired special as untracked — the TV calendar lists it (#596 review)', () => {
    // The review (#596): the wanted sweep leaves specials out (#297), so the
    // missing rule cannot claim them — but GET /modules/tv/calendar lists
    // them. They stay, with a status saying Mediarr is not looking for them.
    const special = episodeRow({
      seasonNumber: 0,
      monitored: false,
      airDate: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(toTvCalendarItem(special, NOW)?.status).toBe('untracked');
  });

  it('answers untracked for an aired, monitored special too', () => {
    // A special nobody can unmonitor (#297): the season-0 check, not the
    // monitored flag, is what keeps it out of the missing rule.
    const special = episodeRow({
      seasonNumber: 0,
      monitored: true,
      airDate: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(toTvCalendarItem(special, NOW)?.status).toBe('untracked');
  });

  it('answers untracked for an unmonitored aired episode without a file', () => {
    // The store's window query leaves these out, so the mapper only meets
    // one from another source — and answers the honest "not tracked".
    const unmonitored = episodeRow({
      monitored: false,
      airDate: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(toTvCalendarItem(unmonitored, NOW)?.status).toBe('untracked');
  });

  it('falls back to the series title when the episode has none', () => {
    const item = toTvCalendarItem(episodeRow({ title: null }), NOW);
    expect(item?.title).toBe('Sherlock Holmes');
  });

  it('counts a gone library file as no file, again', () => {
    const gone = episodeRow({
      filePath: '/media/missing.mp4',
      libraryFileGone: true,
      airDate: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(toTvCalendarItem(gone, NOW)?.status).toBe('missing');
  });
});

describe('toTvCalendarItem — the series identity and artwork (#596 review)', () => {
  it('carries the series id the calendar page opens', () => {
    // The calendar page (#597) opens /tv/series/{id}, and two series may
    // share a title — so the entry carries the id, not just the title.
    const item = toTvCalendarItem(
      episodeRow({ seriesId: 'series-42', seriesTitle: 'Sherlock Holmes' }),
      NOW,
    );
    expect(item?.seriesId).toBe('series-42');
    expect(item?.seriesTitle).toBe('Sherlock Holmes');
  });

  it('carries the series poster and backdrop for an episode without a still', () => {
    // As the missing list (#593) has them: an episode with no still shows
    // its series' artwork instead of a blank tile.
    const item = toTvCalendarItem(
      episodeRow({
        stillUrl: null,
        seriesPosterUrl: 'https://example/poster.jpg',
        seriesBackdropPath: '/h2VaBw9Gm1LvVsnzvkTC0DRk9qq.jpg',
        seriesCoverVersion: null,
        seriesBackdropVersion: null,
      }),
      NOW,
    );
    expect(item?.stillUrl).toBeNull();
    expect(item?.seriesPosterUrl).toBe('https://example/poster.jpg');
    expect(item?.seriesBackdropUrl).not.toBeNull();
  });

  it('leaves the backdrop null when the series has no backdrop path', () => {
    const item = toTvCalendarItem(
      episodeRow({ stillUrl: null, seriesPosterUrl: null, seriesBackdropPath: null }),
      NOW,
    );
    expect(item?.seriesPosterUrl).toBeNull();
    expect(item?.seriesBackdropUrl).toBeNull();
  });
});

describe('toMovieCalendarItems (#596 — the status rule)', () => {
  it('answers not_out_yet for a future release date', () => {
    const items = toMovieCalendarItems(
      movieRow({
        theatricalReleaseDate: '2027-03-31',
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
      ANY_WINDOW,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      status: 'not_out_yet',
      releaseDateType: 'theatrical',
      date: '2027-03-31',
    });
  });

  it('answers in_library for a movie with a file, however recent its date', () => {
    const items = toMovieCalendarItems(
      movieRow({
        hasFile: true,
        theatricalReleaseDate: '2026-12-28',
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
      ANY_WINDOW,
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe('in_library');
  });

  it('answers missing once the released rule (#519) counts it released', () => {
    const items = toMovieCalendarItems(
      movieRow({
        theatricalReleaseDate: '2026-01-01',
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
      ANY_WINDOW,
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe('missing');
  });

  it('leaves out a movie inside the availability window — the missing list owns it', () => {
    // Cinema date three days ago, no digital/physical: released on
    // theatrical + 90 days (#519), so not missing yet and not out yet.
    const items = toMovieCalendarItems(
      movieRow({
        theatricalReleaseDate: '2026-12-26',
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
      ANY_WINDOW,
    );
    expect(items).toEqual([]);
  });

  it('leaves out an unmonitored movie the rule would call missing', () => {
    const items = toMovieCalendarItems(
      movieRow({
        monitored: false,
        theatricalReleaseDate: '2026-01-01',
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
      ANY_WINDOW,
    );
    expect(items).toEqual([]);
  });

  it('leaves out a movie with no dates at all', () => {
    const items = toMovieCalendarItems(
      movieRow({
        theatricalReleaseDate: null,
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
      ANY_WINDOW,
    );
    expect(items).toEqual([]);
  });
});

describe("toMovieCalendarItems — the review's per-date entries (#596)", () => {
  it('gives each release date in the window its own entry', () => {
    // The review (#596): the earliest date alone hid the later releases. A
    // movie released in cinemas 2 months ago with a digital release 2 days
    // ago showed as missing on the cinema date only — the digital day that
    // mattered was hidden. Each stored date in the window gets its own
    // entry with its releaseDateType.
    const items = toMovieCalendarItems(
      movieRow({
        theatricalReleaseDate: '2026-10-29',
        digitalReleaseDate: '2026-12-27',
        physicalReleaseDate: null,
      }),
      NOW,
      { startDay: '2026-10-01', endDay: '2027-01-31' },
    );
    expect(items.map((item) => [item.date, item.releaseDateType, item.status])).toEqual([
      ['2026-10-29', 'theatrical', 'missing'],
      ['2026-12-27', 'digital', 'missing'],
    ]);
    // The movie's id repeats across its entries — the DTO documents that.
    expect(items[0]?.id).toBe('movie-1');
    expect(items[1]?.id).toBe('movie-1');
  });

  it('shows the digital day of a movie still in its cinema window', () => {
    // Cinema date 20 days ago is inside the 90-day availability window, so
    // the movie is not released yet and the cinema day is no event; the
    // digital release 10 days out is the day that matters, and it gets its
    // own not_out_yet entry.
    const items = toMovieCalendarItems(
      movieRow({
        theatricalReleaseDate: '2026-12-09',
        digitalReleaseDate: '2027-01-08',
        physicalReleaseDate: null,
      }),
      NOW,
      { startDay: '2026-12-01', endDay: '2027-01-31' },
    );
    expect(items.map((item) => [item.date, item.releaseDateType, item.status])).toEqual([
      ['2027-01-08', 'digital', 'not_out_yet'],
    ]);
  });

  it('keeps only the dates that land inside the window', () => {
    // The store fetches a movie when ANY of its dates lands in the window;
    // the mapper keeps only the dates that do, so a physical release past
    // the window's end does not get an entry inside it.
    const items = toMovieCalendarItems(
      movieRow({
        theatricalReleaseDate: '2027-01-15',
        digitalReleaseDate: '2027-06-01',
        physicalReleaseDate: '2027-02-01',
      }),
      NOW,
      { startDay: '2026-12-01', endDay: '2027-01-31' },
    );
    expect(items.map((item) => [item.date, item.releaseDateType])).toEqual([
      ['2027-01-15', 'theatrical'],
    ]);
  });
});

describe('toMusicCalendarItem (#596 — precision)', () => {
  it('leaves a year-only release date out of the calendar', () => {
    // #596: imprecise dates stay out rather than landing on the first of
    // the month or year.
    const item = toMusicCalendarItem(
      albumRow({ firstReleaseDate: '1994-01-01', firstReleasePrecision: 'year' }),
      NOW,
    );
    expect(item).toBeNull();
  });

  it('leaves a month-only release date out of the calendar', () => {
    const item = toMusicCalendarItem(
      albumRow({ firstReleaseDate: '1963-06-01', firstReleasePrecision: 'month' }),
      NOW,
    );
    expect(item).toBeNull();
  });

  it('answers the three statuses for day-precision dates', () => {
    expect(toMusicCalendarItem(albumRow({ hasFile: true }), NOW)?.status).toBe('in_library');
    expect(
      toMusicCalendarItem(albumRow({ firstReleaseDate: '2027-01-01' }), NOW)?.status,
    ).toBe('not_out_yet');
    expect(toMusicCalendarItem(albumRow(), NOW)?.status).toBe('missing');
  });

  it('leaves out a past album the missing rule does not want', () => {
    const item = toMusicCalendarItem(
      albumRow({ missing: false, hasFile: false, firstReleaseDate: '1959-08-17' }),
      NOW,
    );
    expect(item).toBeNull();
  });

  it('carries the artist name', () => {
    expect(toMusicCalendarItem(albumRow(), NOW)?.artistName).toBe('Miles Davis');
  });
});

describe('toBookCalendarItem (#596)', () => {
  it('answers not_out_yet for a future edition', () => {
    const item = toBookCalendarItem(editionRow(), NOW);
    expect(item?.status).toBe('not_out_yet');
    expect(item?.bookId).toBe('book-1');
    expect(item?.authorName).toBe('Herman Melville');
  });

  it('answers missing for a past edition the book rule wants', () => {
    const item = toBookCalendarItem(
      editionRow({ publishDate: '2020-01-01' }),
      NOW,
    );
    expect(item?.status).toBe('missing');
  });

  it('answers in_library for an edition with a file', () => {
    expect(toBookCalendarItem(editionRow({ hasFile: true }), NOW)?.status).toBe('in_library');
  });

  it('leaves out a past edition whose book sits in the library on another', () => {
    // The missing-book rule (#510) is book-level: another edition holding
    // a file means this edition's date is not a wanted event.
    const item = toBookCalendarItem(
      editionRow({ publishDate: '2020-01-01', missing: false, hasFile: false }),
      NOW,
    );
    expect(item).toBeNull();
  });

  it('leaves a year-only publish date out of the calendar', () => {
    expect(
      toBookCalendarItem(
        editionRow({ publishDate: '2012-01-01', publishPrecision: 'year' }),
        NOW,
      ),
    ).toBeNull();
  });
});

describe('toBookWorkCalendarItem (#596 review — books without editions)', () => {
  it('answers not_out_yet for a future work-level publish date', () => {
    // The refresh stores the work's publish date on the book itself when no
    // edition carries one (#596 review); the entry's id is the book's own.
    const item = toBookWorkCalendarItem(bookWorkRow(), NOW);
    expect(item?.status).toBe('not_out_yet');
    expect(item?.id).toBe('book-1');
    expect(item?.bookId).toBe('book-1');
    expect(item?.authorName).toBe('Herman Melville');
    expect(item?.date).toBe('2027-01-01');
  });

  it('answers missing for a past work-level date the book rule wants', () => {
    const item = toBookWorkCalendarItem(bookWorkRow({ publishDate: '2020-01-01' }), NOW);
    expect(item?.status).toBe('missing');
  });

  it('has no in_library state — a book without editions holds no file', () => {
    // Files ride the editions (#638), so a work-level book that is not
    // missing is simply left out; there is no file to claim.
    const item = toBookWorkCalendarItem(
      bookWorkRow({ publishDate: '2020-01-01', missing: false }),
      NOW,
    );
    expect(item).toBeNull();
  });

  it('leaves a non-day-precision work-level date out', () => {
    expect(toBookWorkCalendarItem(bookWorkRow({ publishPrecision: 'year' }), NOW)).toBeNull();
  });
});