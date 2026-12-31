import { describe, expect, it } from 'vitest';
import { dayTimeText } from './dates';

describe('dayTimeText', () => {
  const now = new Date(2026, 11, 31, 9, 30);
  const text = (...at: [number, number, number, number]) =>
    dayTimeText(new Date(at[0], at[1], at[2], at[3]).toISOString(), 'en', now).replace(/\s/g, ' ');

  it('names today and yesterday, by the calendar and not by 24 hours', () => {
    expect(text(2026, 11, 31, 4)).toBe('today at 4:00 AM');
    expect(text(2026, 11, 30, 1)).toBe('yesterday at 1:00 AM');
    expect(text(2026, 11, 30, 23)).toBe('yesterday at 11:00 PM');
  });

  it('gives the date before that', () => {
    expect(text(2026, 11, 29, 23)).toMatch(/December 29/);
  });
});
