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
