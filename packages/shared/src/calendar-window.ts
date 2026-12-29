/**
 * Calendar window validation (issue #102), shared by the TV module's
 * GET /calendar and the cross-module GET /api/v1/calendar (#596) so both
 * routes bound a window with one implementation. Pure decision logic,
 * kept out of the routes so the boundary rules are unit-testable.
 *
 * Accepted bound formats:
 * - `YYYY-MM-DD` — expanded to UTC day boundaries: start = 00:00:00.000,
 *   end = 23:59:59.999 of that day, so a date-only `end` includes the
 *   whole airing day the way a calendar UI expects.
 * - Full ISO-8601 timestamp — used as-is.
 */

/** One year plus a leap day; anything wider is a UI mistake, not a query. */
export const CALENDAR_WINDOW_MAX_DAYS = 366;

const MS_PER_DAY = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export type CalendarWindowResult =
  | { ok: true; start: Date; end: Date; startEcho: string; endEcho: string }
  | { ok: false; error: 'invalid_window' | 'window_order' | 'window_too_large' };

function parseBound(value: unknown, isEnd: boolean): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (DATE_ONLY.test(trimmed)) {
    const midnight = new Date(`${trimmed}T00:00:00.000Z`);
    // Round-trip rejects calendar-invalid dates like 2026-02-30, which the
    // Date constructor would silently roll over to the next month.
    if (Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== trimmed) {
      return null;
    }
    return isEnd ? new Date(midnight.getTime() + MS_PER_DAY - 1) : midnight;
  }
  const timestamp = new Date(trimmed);
  return Number.isNaN(timestamp.getTime()) ? null : timestamp;
}

export function parseCalendarWindow(query: {
  start?: unknown;
  end?: unknown;
}): CalendarWindowResult {
  const start = parseBound(query.start, false);
  const end = parseBound(query.end, true);
  if (start === null || end === null) {
    return { ok: false, error: 'invalid_window' };
  }
  if (start.getTime() > end.getTime()) {
    return { ok: false, error: 'window_order' };
  }
  if (end.getTime() - start.getTime() > CALENDAR_WINDOW_MAX_DAYS * MS_PER_DAY) {
    return { ok: false, error: 'window_too_large' };
  }
  return {
    ok: true,
    start,
    end,
    startEcho: start.toISOString(),
    endEcho: end.toISOString(),
  };
}