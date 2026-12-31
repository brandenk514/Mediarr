/**
 * A date such as an air date in words: "October 21, 1954". The API sends these
 * as midnight UTC, so they are read as UTC: elsewhere they would be a day off.
 */
export function dateText(isoDate: string, language: string): string {
  return new Date(isoDate).toLocaleDateString(language, { dateStyle: 'long', timeZone: 'UTC' });
}

/** A moment in the user's own time zone: "October 12, 2026 at 9:40 PM". */
export function dateTimeText(isoTime: string, language: string): string {
  return new Date(isoTime).toLocaleString(language, { dateStyle: 'long', timeStyle: 'short' });
}

/** A calendar day such as "2027-01-01" in words: "January 1", or as the options say. */
export function dayText(
  day: string,
  language: string,
  options: Pick<Intl.DateTimeFormatOptions, 'weekday' | 'month' | 'year'> = {},
): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(language, {
    month: 'long',
    day: 'numeric',
    ...options,
    timeZone: 'UTC',
  });
}

/** The name of a day of the week, counted from 0 for Sunday: "Sunday", or "Sun" when short. */
export function weekdayText(
  day: number,
  language: string,
  weekday: 'long' | 'short' = 'long',
): string {
  // January 4, 2026 was a Sunday.
  return new Date(Date.UTC(2026, 0, 4 + day)).toLocaleDateString(language, {
    weekday,
    timeZone: 'UTC',
  });
}

/** The UTC calendar day of a moment, as the statistics key it (#260): "2026-12-28". */
export function utcDayKey(moment: Date): string {
  return moment.toISOString().slice(0, 10);
}

/**
 * A UTC calendar month in short words: "Jul". The statistics charts key
 * their months as "YYYY-MM" (#260), so the first instant of the month is
 * the only day the label needs.
 */
export function monthText(month: string, language: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString(language, {
    month: 'short',
    timeZone: 'UTC',
  });
}

/**
 * A recent moment in the user's own time zone, to go on a sentence with:
 * "today at 4:00 AM", "yesterday at 9:40 PM", and the date before that.
 */
export function dayTimeText(isoTime: string, language: string, now = new Date()): string {
  const moment = new Date(isoTime);
  // Counted in calendar days; a day can have 23 or 25 hours.
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const daysAgo = Math.round((day(now) - day(moment)) / 86_400_000);
  if (daysAgo !== 0 && daysAgo !== 1) return dateTimeText(isoTime, language);
  const parts = new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'short' })
    .formatToParts(moment);
  // The language's own way to join a day and a time, with the day in words.
  const isOfDate = (type: string) => ['weekday', 'era', 'year', 'month', 'day'].includes(type);
  const first = parts.findIndex(({ type }) => isOfDate(type));
  const last = parts.findLastIndex(({ type }) => isOfDate(type));
  const text = (some: typeof parts) => some.map(({ value }) => value).join('');
  const name = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-daysAgo, 'day');
  return `${text(parts.slice(0, first))}${name}${text(parts.slice(last + 1))}`;
}
