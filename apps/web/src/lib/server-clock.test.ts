import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteServerDate, recordedNow } from './server-clock';

describe('recordedNow', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2030-01-01T12:00:00Z') }));
  afterEach(() => {
    noteServerDate(new Date().toUTCString());
    vi.useRealTimers();
  });

  it('goes by the server when the clock of the device is wrong', () => {
    noteServerDate('Tue, 01 Jan 2030 13:00:00 GMT');
    expect(recordedNow()).toBe('2030-01-01T13:00:00.000Z');
  });

  it('never gives the same time twice, or an earlier one', () => {
    vi.setSystemTime(new Date('2030-01-02T12:00:00Z'));
    noteServerDate('Wed, 02 Jan 2030 12:00:01 GMT');
    const times = [recordedNow(), recordedNow()];
    vi.setSystemTime(new Date('2030-01-02T11:59:59Z'));
    times.push(recordedNow());
    expect(times).toEqual([...new Set(times)].sort());
    expect(times[0]).toBe('2030-01-02T12:00:00.000Z');
  });

  it('ignores an answer without a date', () => {
    noteServerDate(null);
    noteServerDate('soon');
    vi.setSystemTime(new Date('2030-01-03T12:00:00Z'));
    expect(recordedNow()).toBe('2030-01-03T12:00:00.000Z');
  });
});
