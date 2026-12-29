import { afterEach, describe, expect, it, vi } from 'vitest';
import { calendarEpisode, calendarItem } from '../test/calendar-item';
import {
  addDays,
  firstDayToShow,
  localDay,
  parseDay,
  releasesByDay,
  separateEpisodes,
  weekStart,
} from './calendar';

afterEach(() => vi.unstubAllEnvs());

describe('the days', () => {
  it.each([
    ['Pacific/Kiritimati', '2026-12-30'],
    ['UTC', '2026-12-29'],
    ['Pacific/Honolulu', '2026-12-29'],
  ])('takes today from the time zone %s, and counts the same days in all of them', (zone, today) => {
    vi.stubEnv('TZ', zone);
    expect(localDay(new Date('2026-12-29T12:00:00Z'))).toBe(today);
    expect(weekStart('2026-12-29')).toBe('2026-12-27');
    expect(weekStart('2026-12-27')).toBe('2026-12-27');
    // Over the end of a year, and over both changes of the clocks.
    expect(addDays('2026-12-27', 27)).toBe('2027-01-23');
    expect(addDays('2027-03-13', 2)).toBe('2027-03-15');
    expect(addDays('2026-11-02', -2)).toBe('2026-10-31');
  });

  it('takes only real days from the address', () => {
    expect(parseDay('2028-02-29')).toBe('2028-02-29');
    for (const bad of [null, '', '2026-02-29', '2026-13-01', '0001-01-01', '2026-1-1', 'today']) {
      expect(parseDay(bad)).toBeNull();
    }
  });

  it('starts with today, else the next day, else the last', () => {
    const days = ['2027-01-05', '2026-12-28', '2026-12-31'];
    expect(firstDayToShow(days, '2026-12-28')).toBe('2026-12-28');
    expect(firstDayToShow(days, '2026-12-29')).toBe('2026-12-31');
    expect(firstDayToShow(days, '2027-02-01')).toBe('2027-01-05');
    expect(firstDayToShow([], '2026-12-29')).toBeUndefined();
  });
});

describe('the releases of a day', () => {
  const day = '2026-12-29';
  const only = (items: Parameters<typeof releasesByDay>[0]) => releasesByDay(items).get(day) ?? [];

  it('joins the episodes of a series, but not of two series with the same title', () => {
    const releases = only([
      calendarEpisode('one', '1', day, { seriesTitle: 'Ghosts', status: 'in_library' }),
      calendarEpisode('two', '1', day, { seriesTitle: 'Ghosts' }),
      calendarEpisode('one', '2', day, { seriesTitle: 'Ghosts', status: 'missing' }),
    ]);
    expect(releases.map(({ items }) => items.map(({ id }) => id))).toEqual([['one-1', 'one-2'], ['two-1']]);
    // One missing episode is worth a look, whatever the others are.
    expect(releases[0]).toMatchObject({ status: 'missing', to: '/tv/series/one?season=1' });
    expect(separateEpisodes(releases).map(({ getId, status }) => [getId, status])).toEqual([
      ['one-1', 'in_library'],
      ['one-2', 'missing'],
      ['two-1', 'not_out_yet'],
    ]);
  });

  it('puts the episodes of a series in order, with specials last', () => {
    // The API sorts the episodes of one day by their id, which is random.
    const releases = only([
      calendarEpisode('one', '10', day),
      calendarEpisode('one', '1', day, { id: 'special', seasonNumber: 0 }),
      calendarEpisode('one', '1', day, { id: 'next-season', seasonNumber: 2 }),
      calendarEpisode('one', '5-6', day),
      calendarEpisode('one', '9', day),
    ]);
    expect(separateEpisodes(releases).map(({ getId }) => getId)).toEqual([
      'one-5-6',
      'one-9',
      'one-10',
      'next-season',
      'special',
    ]);
    expect(releases[0]?.to).toBe('/tv/series/one?season=1');
  });

  it('shows a book with two editions once, and as there when one of them is', () => {
    const edition = { mediaType: 'book', bookId: 'book-1', date: day } as const;
    const releases = only([
      calendarItem({ ...edition, id: 'epub', status: 'not_out_yet' }),
      calendarItem({ ...edition, id: 'pdf', status: 'in_library' }),
    ]);
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ status: 'in_library', getId: 'book-1', to: '/books/books/book-1' });
    expect(separateEpisodes(releases)).toHaveLength(1);
  });

  it('shows a movie once a day, and again on another day', () => {
    const movie = { mediaType: 'movie', id: 'm1' } as const;
    const days = releasesByDay([
      calendarItem({ ...movie, date: day, releaseDateType: 'digital' }),
      calendarItem({ ...movie, date: day, releaseDateType: 'physical' }),
      calendarItem({ ...movie, date: '2027-01-02', releaseDateType: 'theatrical' }),
    ]);
    expect([...days].map(([date, { length }]) => [date, length])).toEqual([[day, 1], ['2027-01-02', 1]]);
  });
});
