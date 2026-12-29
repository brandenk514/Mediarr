import { describe, expect, it } from 'vitest';
import { CALENDAR_WINDOW_MAX_DAYS, parseCalendarWindow } from './calendar-window.js';

describe('parseCalendarWindow', () => {
  it('accepts a valid date-only window and echoes ISO bounds', () => {
    const result = parseCalendarWindow({ start: '2026-12-01', end: '2026-12-07' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Date-only bounds expand to UTC day boundaries: start at midnight,
    // end at the last millisecond of the airing day.
    expect(result.start.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(result.end.toISOString()).toBe('2026-12-07T23:59:59.999Z');
    expect(result.startEcho).toBe('2026-12-01T00:00:00.000Z');
    expect(result.endEcho).toBe('2026-12-07T23:59:59.999Z');
  });

  it('accepts full ISO timestamps and uses them unchanged', () => {
    const result = parseCalendarWindow({
      start: '2026-12-01T08:30:00.000Z',
      end: '2026-12-02T20:00:00.000Z',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.start.toISOString()).toBe('2026-12-01T08:30:00.000Z');
    expect(result.end.toISOString()).toBe('2026-12-02T20:00:00.000Z');
  });

  it('accepts a single-day window and an instant-long window', () => {
    expect(parseCalendarWindow({ start: '2026-12-01', end: '2026-12-01' }).ok).toBe(true);
    const instant = parseCalendarWindow({
      start: '2026-12-01T00:00:00.000Z',
      end: '2026-12-01T00:00:00.000Z',
    });
    expect(instant.ok).toBe(true);
  });

  it('rejects missing, empty, non-string and unparseable bounds with invalid_window', () => {
    const cases: Array<{ start?: unknown; end?: unknown }> = [
      {},
      { start: '2026-12-01' },
      { end: '2026-12-01' },
      { start: '', end: '2026-12-01' },
      { start: '   ', end: '2026-12-01' },
      { start: 1764547200000, end: '2026-12-01' },
      { start: ['2026-12-01'], end: '2026-12-01' },
      { start: 'not-a-date', end: '2026-12-01' },
      { start: '2026-12-01', end: 'yesterday' },
      // Calendar-invalid date that Date would silently roll over.
      { start: '2026-02-30', end: '2026-03-05' },
    ];
    for (const query of cases) {
      const result = parseCalendarWindow(query);
      expect(result, JSON.stringify(query)).toEqual({ ok: false, error: 'invalid_window' });
    }
  });

  it('rejects start after end with window_order', () => {
    expect(parseCalendarWindow({ start: '2026-12-08', end: '2026-12-01' })).toEqual({
      ok: false,
      error: 'window_order',
    });
    expect(
      parseCalendarWindow({ start: '2026-12-01T12:00:00.000Z', end: '2026-12-01T11:59:59.999Z' }),
    ).toEqual({ ok: false, error: 'window_order' });
  });

  it('allows a window up to the max and rejects one beyond it', () => {
    const maxStart = new Date('2025-01-01T00:00:00.000Z');
    const maxEnd = new Date(maxStart.getTime() + CALENDAR_WINDOW_MAX_DAYS * 86_400_000);
    const atMax = parseCalendarWindow({
      start: maxStart.toISOString(),
      end: maxEnd.toISOString(),
    });
    expect(atMax.ok).toBe(true);

    const pastMax = parseCalendarWindow({
      start: maxStart.toISOString(),
      end: new Date(maxEnd.getTime() + 1).toISOString(),
    });
    expect(pastMax).toEqual({ ok: false, error: 'window_too_large' });
  });

  it('trims surrounding whitespace before parsing', () => {
    const result = parseCalendarWindow({ start: ' 2026-12-01 ', end: ' 2026-12-07 ' });
    expect(result.ok).toBe(true);
  });
});