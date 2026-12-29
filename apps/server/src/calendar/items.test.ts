import { describe, expect, it } from 'vitest';
import type { TvCalendarEpisodeRow } from '@mediarr/module-tv';
import {
  calendarMovieReleaseDate,
  toBookCalendarItem,
  toMovieCalendarItem,
  toMusicCalendarItem,
  toTvCalendarItem,
  type CalendarBookRow,
  type CalendarMovieRow,
  type CalendarMusicRow,
} from './items.js';

const NOW = new Date('2026-12-29T12:00:00.000Z');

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
    ...overrides,
  };
}

function movieRow(overrides: Partial<CalendarMovieRow> = {}): CalendarMovieRow {
  return {
    id: 'movie-1',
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

  it('leaves out a special nobody monitors — specials are never missing (#510)', () => {
    const special = episodeRow({
      seasonNumber: 0,
      monitored: false,
      airDate: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(toTvCalendarItem(special, NOW)).toBeNull();
  });

  it('leaves out an unmonitored aired episode without a file', () => {
    const unmonitored = episodeRow({
      monitored: false,
      airDate: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(toTvCalendarItem(unmonitored, NOW)).toBeNull();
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

describe('calendarMovieReleaseDate (#596 — which of the three dates)', () => {
  it('places a movie on its earliest date and reports which one', () => {
    expect(
      calendarMovieReleaseDate(movieRow({ physicalReleaseDate: '1999-10-05' })),
    ).toEqual({ date: '1999-03-31', releaseDateType: 'theatrical' });
    expect(
      calendarMovieReleaseDate(movieRow({ theatricalReleaseDate: null })),
    ).toEqual({ date: '1999-08-03', releaseDateType: 'digital' });
  });

  it('lets the cinema date win a tie', () => {
    expect(
      calendarMovieReleaseDate(movieRow({ digitalReleaseDate: '1999-03-31' })),
    ).toEqual({ date: '1999-03-31', releaseDateType: 'theatrical' });
  });

  it('answers null when TMDB knows no date at all — no day to place on', () => {
    expect(
      calendarMovieReleaseDate(
        movieRow({
          theatricalReleaseDate: null,
          digitalReleaseDate: null,
          physicalReleaseDate: null,
        }),
      ),
    ).toBeNull();
  });
});

describe('toMovieCalendarItem (#596)', () => {
  it('answers not_out_yet for a future release date', () => {
    const item = toMovieCalendarItem(
      movieRow({
        theatricalReleaseDate: '2027-03-31',
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
    );
    expect(item?.status).toBe('not_out_yet');
    expect(item?.releaseDateType).toBe('theatrical');
    expect(item?.date).toBe('2027-03-31');
  });

  it('answers in_library for a movie with a file, however recent its date', () => {
    const item = toMovieCalendarItem(
      movieRow({ hasFile: true, theatricalReleaseDate: '2026-12-28' }),
      NOW,
    );
    expect(item?.status).toBe('in_library');
  });

  it('answers missing once the released rule (#519) counts it released', () => {
    const item = toMovieCalendarItem(
      movieRow({ theatricalReleaseDate: '2026-01-01' }),
      NOW,
    );
    expect(item?.status).toBe('missing');
  });

  it('leaves out a movie inside the availability window — the missing list owns it', () => {
    // Cinema date three days ago, no digital/physical: released on
    // theatrical + 90 days (#519), so not missing yet and not out yet.
    const item = toMovieCalendarItem(
      movieRow({
        theatricalReleaseDate: '2026-12-26',
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
    );
    expect(item).toBeNull();
  });

  it('leaves out an unmonitored movie the rule would call missing', () => {
    const item = toMovieCalendarItem(
      movieRow({ monitored: false, theatricalReleaseDate: '2026-01-01' }),
      NOW,
    );
    expect(item).toBeNull();
  });

  it('leaves out a movie with no dates at all', () => {
    const item = toMovieCalendarItem(
      movieRow({
        theatricalReleaseDate: null,
        digitalReleaseDate: null,
        physicalReleaseDate: null,
      }),
      NOW,
    );
    expect(item).toBeNull();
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