import { describe, expect, it } from 'vitest';
import { parsePreciseDate } from './date-precision.js';

/**
 * The parser the music and books metadata refreshes (#596) run provider
 * dates through: precision is recorded, never guessed — an ambiguous or
 * invalid value is null, and a month or year keeps its placeholder day
 * with the precision that marks it as not-a-day.
 */
describe('parsePreciseDate — ISO shapes', () => {
  it('reads a full day as day precision', () => {
    expect(parsePreciseDate('1973-03-01')).toEqual({ date: '1973-03-01', precision: 'day' });
    expect(parsePreciseDate('2026-12-29')).toEqual({ date: '2026-12-29', precision: 'day' });
  });

  it('rejects calendar-invalid days instead of rolling them over', () => {
    expect(parsePreciseDate('2026-02-30')).toBeNull();
    expect(parsePreciseDate('2026-13-01')).toBeNull();
    expect(parsePreciseDate('2026-00-10')).toBeNull();
  });

  it('reads the full timestamp calibre writes as day precision (#405 review)', () => {
    // Calibre always writes the time and the zone beside the day; the
    // day the document reports is what the calendar places.
    expect(parsePreciseDate('1999-05-04T00:00:00+00:00')).toEqual({
      date: '1999-05-04',
      precision: 'day',
    });
    expect(parsePreciseDate('2021-07-15T13:45:00Z')).toEqual({
      date: '2021-07-15',
      precision: 'day',
    });
    expect(parsePreciseDate('2021-07-15T13:45:00.123+02:00')).toEqual({
      date: '2021-07-15',
      precision: 'day',
    });
    expect(parsePreciseDate('2021-07-15T13:45')).toEqual({ date: '2021-07-15', precision: 'day' });
    // The year zero rule reaches the timestamp shape, and a timestamp that
    // is not one is no date.
    expect(parsePreciseDate('0000-01-01T00:00:00+00:00')).toBeNull();
    expect(parsePreciseDate('2026-02-30T00:00:00Z')).toBeNull();
    expect(parsePreciseDate('2021-07-15T13:45:00+00:00x')).toBeNull();
  });

  it('reads a bare month as the first of it, at month precision', () => {
    expect(parsePreciseDate('1963-06')).toEqual({ date: '1963-06-01', precision: 'month' });
    expect(parsePreciseDate('2026-13')).toBeNull();
  });

  it('reads a bare year as the first of it, at year precision', () => {
    expect(parsePreciseDate('1994')).toEqual({ date: '1994-01-01', precision: 'year' });
    expect(parsePreciseDate('994')).toBeNull();
  });

  it('rejects year 0000 in every shape — Postgres keeps no year zero (#596 review)', () => {
    // "0000-01-01" used to come back as a day the date column refuses, and
    // a store error is not a provider error: it ended the whole refresh run
    // and skipped every album after it.
    expect(parsePreciseDate('0000-01-01')).toBeNull();
    expect(parsePreciseDate('0000-06')).toBeNull();
    expect(parsePreciseDate('April 18, 0000')).toBeNull();
    expect(parsePreciseDate('18 April 0000')).toBeNull();
    expect(parsePreciseDate('18.02.0000')).toBeNull();
    expect(parsePreciseDate('18/04/0000')).toBeNull();
  });
});

describe('parsePreciseDate — numbers and named formats', () => {
  it('reads a number as a year', () => {
    expect(parsePreciseDate(2012)).toEqual({ date: '2012-01-01', precision: 'year' });
    expect(parsePreciseDate(2012.5)).toBeNull();
  });

  it('reads named days in both orderings, with ordinals and abbreviations', () => {
    expect(parsePreciseDate('April 18, 2010')).toEqual({ date: '2010-04-18', precision: 'day' });
    expect(parsePreciseDate('Apr 08, 2021')).toEqual({ date: '2021-04-08', precision: 'day' });
    expect(parsePreciseDate('April 18th, 2010')).toEqual({ date: '2010-04-18', precision: 'day' });
    expect(parsePreciseDate('18 April 2010')).toEqual({ date: '2010-04-18', precision: 'day' });
    expect(parsePreciseDate('8 Apr 2021')).toEqual({ date: '2021-04-08', precision: 'day' });
    expect(parsePreciseDate('Sept 1, 2020')).toEqual({ date: '2020-09-01', precision: 'day' });
  });

  it('reads a named month without a day as month precision', () => {
    expect(parsePreciseDate('June 1963')).toEqual({ date: '1963-06-01', precision: 'month' });
    expect(parsePreciseDate('Jun 1963')).toEqual({ date: '1963-06-01', precision: 'month' });
    // The year's digits are not a day: "March 1999" is a month, not March 19th.
    expect(parsePreciseDate('March 1999')).toEqual({ date: '1999-03-01', precision: 'month' });
    expect(parsePreciseDate('January 1938')).toEqual({ date: '1938-01-01', precision: 'month' });
  });

  it('rejects a month name that is not one', () => {
    expect(parsePreciseDate('Xyzzy 1, 2020')).toBeNull();
    expect(parsePreciseDate('1 Xyzzy 2020')).toBeNull();
  });
});

describe('parsePreciseDate — dotted dates', () => {
  it('reads day-first when only one reading fits', () => {
    expect(parsePreciseDate('18.02.2026')).toEqual({ date: '2026-02-18', precision: 'day' });
    expect(parsePreciseDate('02.18.2026')).toEqual({ date: '2026-02-18', precision: 'day' });
  });

  it('refuses a dotted date whose two readings both fit', () => {
    // 11.12 is both an 11th-of-December and a November-12th day: the
    // store keeps no date rather than a guessed one.
    expect(parsePreciseDate('11.12.2026')).toBeNull();
    expect(parsePreciseDate('01.02.2026')).toBeNull();
  });

  it('refuses a dotted date whose only reading is calendar-invalid', () => {
    expect(parsePreciseDate('30.02.2026')).toBeNull();
  });
});

describe('parsePreciseDate — slashed dates (#596 review)', () => {
  it('reads both orderings when only one reading fits', () => {
    // 04/18 and 18/04 can only be April 18th: the dotted rule's readings
    // serve the slash form the same way.
    expect(parsePreciseDate('04/18/2010')).toEqual({ date: '2010-04-18', precision: 'day' });
    expect(parsePreciseDate('18/04/2010')).toEqual({ date: '2010-04-18', precision: 'day' });
  });

  it('refuses a slashed date whose two readings both fit', () => {
    expect(parsePreciseDate('11/12/2026')).toBeNull();
    expect(parsePreciseDate('01/02/2026')).toBeNull();
  });

  it('refuses a slashed date whose only reading is calendar-invalid', () => {
    expect(parsePreciseDate('30/02/2026')).toBeNull();
  });
});

describe('parsePreciseDate — absent and unusable values', () => {
  it('answers null for absent, empty and non-string values', () => {
    expect(parsePreciseDate(null)).toBeNull();
    expect(parsePreciseDate(undefined)).toBeNull();
    expect(parsePreciseDate('')).toBeNull();
    expect(parsePreciseDate('   ')).toBeNull();
    expect(parsePreciseDate({})).toBeNull();
    expect(parsePreciseDate([])).toBeNull();
  });

  it('answers null for free text that carries no date shape', () => {
    expect(parsePreciseDate('sometime in the nineties')).toBeNull();
    expect(parsePreciseDate('2012?')).toBeNull();
  });
});