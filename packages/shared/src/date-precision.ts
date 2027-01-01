/**
 * Date-precision parsing (#596): the metadata providers report release and
 * publish dates at whatever precision they know — MusicBrainz "1973-03-01"
 * or "1973", OpenLibrary "2022-10-04", "April 18, 2010", "1 May 2021",
 * "18.02.2026", "04/18/2010" or "2012" — and the calendar may only place a
 * date it knows to the day. This turns a provider value into a calendar day
 * plus the precision it was reported at, so the store keeps "month of June
 * 1963" as June and knows it is not a day; an unparseable value is null,
 * never guessed.
 *
 * One implementation for every module (the settings convention), used by
 * the music and books metadata refreshes.
 */

/** How precisely a provider reported a date (#596). */
export type DatePrecision = 'day' | 'month' | 'year';

/** A provider date parsed to a calendar day and its precision. */
export interface PreciseDate {
  /**
   * YYYY-MM-DD. At month precision the first of the month, at year
   * precision the first of the year — a placeholder the precision field
   * marks as not-a-day, so nothing places it on the calendar as one.
   */
  date: string;
  precision: DatePrecision;
}

const FULL_MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTHS_BY_NAME = new Map<string, number>(
  FULL_MONTHS.map((name, index) => [name, index + 1]),
);
// OpenLibrary and MusicBrainz both carry abbreviated month names ("Apr
// 08, 2021"); the abbreviations are unambiguous prefixes of the full ones.
// A Map, not an object: the keys come from provider values, and a plain
// object would answer "constructor" through its prototype chain.
const MONTH_ABBREVIATIONS = new Map<string, number>([
  ['jan', 1],
  ['feb', 2],
  ['mar', 3],
  ['apr', 4],
  ['jun', 6],
  ['jul', 7],
  ['aug', 8],
  ['sep', 9],
  ['sept', 9],
  ['oct', 10],
  ['nov', 11],
  ['dec', 12],
]);

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH = /^(\d{4})-(\d{2})$/;
const YEAR_ONLY = /^(\d{4})$/;
/**
 * "1999-05-04T00:00:00+00:00" — the full timestamp calibre writes its
 * dates in (#405 review): the time and the zone ride along, and the
 * calendar places the day the document reports. Every run is bounded, so
 * the pattern stays linear whatever a sidecar holds.
 */
const ISO_TIMESTAMP =
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored over a bounded shape: every quantifier is bounded and no group that repeats carries an unbounded run
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
/** "April 18, 2010" / "Apr 08, 2021" — month name before the day. */
const NAMED_DAY_MONTH_FIRST =
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored ^…$ over short provider strings; every quantifier is bounded and no class nests inside itself
  /^(?:(\d{4})[/-])?([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/;
/** "18 April 2010" / "8 Apr 2021" — day before the month name. */
const NAMED_DAY_DAY_FIRST =
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored ^…$ over short provider strings; every quantifier is bounded and no class nests inside itself
  /^(?:(\d{4})[/-])?(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/;
/** "June 1963" / "Jun 1963". */
const NAMED_MONTH = /^([A-Za-z]{3,9})\.?,?\s+(\d{4})$/;
/** "18.02.2026" — day-first unless only one reading is valid. */
const DOTTED = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
/** "04/18/2010" / "18/04/2010" — the dotted rule's slash form (#596 review). */
const SLASHED = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

function monthNumber(name: string): number | null {
  const lower = name.toLowerCase();
  return MONTHS_BY_NAME.get(lower) ?? MONTH_ABBREVIATIONS.get(lower) ?? null;
}

/**
 * Whether a year is one the store can hold. Postgres counts years without
 * a year zero, so "0000-01-01" — which the JS Date accepts — is a value no
 * date column can keep (#596 review): every pattern that carries a year
 * runs it through this, the ISO shapes included.
 */
function inYearRange(year: number): boolean {
  return year >= 1 && year <= 9999;
}

/** A real calendar day, or null for values like 2026-02-30. */
function validDay(year: number, month: number, day: number): string | null {
  if (!inYearRange(year)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

function validMonth(year: number, month: number): string | null {
  if (!inYearRange(year)) return null;
  if (month < 1 || month > 12) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

function validYear(year: number): string | null {
  if (!inYearRange(year)) return null;
  return `${String(year).padStart(4, '0')}-01-01`;
}

/**
 * A numeric triple ("18.02.2026", "04/18/2010") as a day, when exactly one
 * reading fits: 18.02 is day-first, 02.18 month-first, 11.12 both — and a
 * date that fits both readings is never guessed (#596 review: the dotted
 * rule serves the slash form the same way).
 */
function numericTripleDate(first: number, second: number, year: number): PreciseDate | null {
  if (first > 12 && second <= 12) {
    const date = validDay(year, second, first);
    return date === null ? null : { date, precision: 'day' };
  }
  if (second > 12 && first <= 12) {
    const date = validDay(year, first, second);
    return date === null ? null : { date, precision: 'day' };
  }
  return null;
}

/**
 * Parses a provider date value to its precision and calendar day. Numbers
 * are years (MusicBrainz and OpenLibrary both send bare years); free-form
 * strings go through the patterns above. Anything else — including a dotted
 * or slashed date whose two readings both fit — is null: the store keeps no
 * date rather than a guessed one.
 */
export function parsePreciseDate(raw: unknown): PreciseDate | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw)) return null;
    const date = validYear(raw);
    return date === null ? null : { date, precision: 'year' };
  }
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value === '') return null;

  const isoDay = ISO_DAY.exec(value);
  if (isoDay !== null) {
    const date = validDay(Number(isoDay[1]), Number(isoDay[2]), Number(isoDay[3]));
    return date === null ? null : { date, precision: 'day' };
  }
  const isoMonth = ISO_MONTH.exec(value);
  if (isoMonth !== null) {
    const date = validMonth(Number(isoMonth[1]), Number(isoMonth[2]));
    return date === null ? null : { date, precision: 'month' };
  }
  const yearOnly = YEAR_ONLY.exec(value);
  if (yearOnly !== null) {
    const date = validYear(Number(yearOnly[1]));
    return date === null ? null : { date, precision: 'year' };
  }

  // The full timestamp: the time and the zone say nothing about the day
  // the calendar places, so it lands at day precision (#405 review).
  const isoTimestamp = ISO_TIMESTAMP.exec(value);
  if (isoTimestamp !== null) {
    const date = validDay(Number(isoTimestamp[1]), Number(isoTimestamp[2]), Number(isoTimestamp[3]));
    return date === null ? null : { date, precision: 'day' };
  }

  const monthFirst = NAMED_DAY_MONTH_FIRST.exec(value);
  if (monthFirst !== null) {
    // The regex guarantees the group exists; the ?? keeps the type total.
    const month = monthNumber(monthFirst[2] ?? '');
    const date =
      month === null ? null : validDay(Number(monthFirst[1] ?? monthFirst[4]), month, Number(monthFirst[3]));
    return date === null ? null : { date, precision: 'day' };
  }
  const dayFirst = NAMED_DAY_DAY_FIRST.exec(value);
  if (dayFirst !== null) {
    const month = monthNumber(dayFirst[3] ?? '');
    const date =
      month === null ? null : validDay(Number(dayFirst[1] ?? dayFirst[4]), month, Number(dayFirst[2]));
    return date === null ? null : { date, precision: 'day' };
  }

  const namedMonth = NAMED_MONTH.exec(value);
  if (namedMonth !== null) {
    const month = monthNumber(namedMonth[1] ?? '');
    if (month === null) return null;
    const date = validMonth(Number(namedMonth[2]), month);
    return date === null ? null : { date, precision: 'month' };
  }

  const dotted = DOTTED.exec(value);
  if (dotted !== null) {
    return numericTripleDate(Number(dotted[1]), Number(dotted[2]), Number(dotted[3]));
  }

  const slashed = SLASHED.exec(value);
  if (slashed !== null) {
    return numericTripleDate(Number(slashed[1]), Number(slashed[2]), Number(slashed[3]));
  }

  return null;
}