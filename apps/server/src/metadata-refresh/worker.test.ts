import { describe, expect, it } from 'vitest';
import { dailyCutoffDay, refreshAddedSince, refreshCutoffDay } from './worker.js';

describe('dailyCutoffDay (#596 review — the daily scope)', () => {
  it('is the day two weeks before the evaluation day', () => {
    // The review (#596): "titles without a date, or with one that is in the
    // future or recent, are worth a daily look; the rest can wait for
    // weeks." Two weeks is the recent window a date must fall in — or be
    // after — to be asked for every day.
    expect(dailyCutoffDay(new Date('2026-12-29T12:00:00.000Z'))).toBe('2026-12-15');
  });

  it('rolls over the month and year boundaries', () => {
    expect(dailyCutoffDay(new Date('2026-01-05T00:00:00.000Z'))).toBe('2025-12-22');
    expect(dailyCutoffDay(new Date('2026-03-01T00:00:00.000Z'))).toBe('2026-02-15');
  });
});

describe('refreshCutoffDay (#596 review — the daily run vs the manual one)', () => {
  it('scopes a daily scheduled run to recent or future dates', () => {
    const cutoff = refreshCutoffDay({ data: { daily: true } });
    expect(cutoff).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(cutoff).toBe(dailyCutoffDay(new Date()));
  });

  it('asks for everything on a manual trigger — no flag, no cutoff', () => {
    // The manual POST carries no `daily` flag, so the sweep asks for every
    // title — the full sweep the scheduled run is scoped away from.
    expect(refreshCutoffDay({ data: {} })).toBeUndefined();
    expect(refreshCutoffDay({ data: { daily: false } })).toBeUndefined();
    expect(refreshCutoffDay({})).toBeUndefined();
  });
});
describe('refreshAddedSince — the run after a library scan', () => {
  it('takes the albums of the last day, and leaves the other runs as they were', () => {
    const now = new Date('2026-12-31T12:00:00.000Z');
    expect(refreshAddedSince({ data: { added: true } }, now)).toEqual(
      new Date('2026-12-30T12:00:00.000Z'),
    );
    expect(refreshCutoffDay({ data: { added: true } })).toBeUndefined();
    expect(refreshAddedSince({ data: { daily: true } }, now)).toBeUndefined();
    expect(refreshAddedSince({ data: {} }, now)).toBeUndefined();
    expect(refreshAddedSince({}, now)).toBeUndefined();
  });
});
