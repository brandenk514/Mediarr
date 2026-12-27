import { describe, expect, it } from 'vitest';
import { STATS_MODULE_IDS } from '../stats/store.js';
import {
  STATS_SNAPSHOT_INTERVAL_MS,
  runStatsSnapshot,
  type StatsSnapshotStore,
} from './stats-snapshot.js';

/**
 * The daily snapshot job (#263) against a fake store: the UTC day
 * arithmetic and the per-module record + previous-day completion order.
 * The rollup SQL itself lives in the stats store, whose tests own it.
 */

interface RecordedCall {
  moduleId: string;
  now: Date;
  dayStart: Date;
  dayEnd: Date;
}

interface CompletedCall {
  moduleId: string;
  dayStart: Date;
  dayEnd: Date;
}

function fakeStore(): StatsSnapshotStore & {
  recorded: RecordedCall[];
  completed: CompletedCall[];
} {
  const recorded: RecordedCall[] = [];
  const completed: CompletedCall[] = [];
  return {
    recorded,
    completed,
    async recordDailySnapshot(moduleId, now, dayStart, dayEnd) {
      recorded.push({ moduleId, now, dayStart, dayEnd });
    },
    async completeDailyGrabs(moduleId, dayStart, dayEnd) {
      completed.push({ moduleId, dayStart, dayEnd });
    },
  };
}

describe('runStatsSnapshot', () => {
  it('records every module’s day row and completes the previous day’s grabs', async () => {
    const store = fakeStore();
    const now = new Date('2026-12-26T15:30:00Z');
    const result = await runStatsSnapshot({ store, now: () => now });

    expect(result).toEqual({ day: '2026-12-26', modules: STATS_MODULE_IDS.length });
    expect(store.recorded.map((call) => call.moduleId)).toEqual([...STATS_MODULE_IDS]);
    for (const call of store.recorded) {
      // The state figures ride the run's moment; the window is the whole
      // UTC day the job is recording.
      expect(call.now).toBe(now);
      expect(call.dayStart.toISOString()).toBe('2026-12-26T00:00:00.000Z');
      expect(call.dayEnd.toISOString()).toBe('2026-12-27T00:00:00.000Z');
    }
    // The completed window is the previous UTC day — closed by the run,
    // so that row's grabbed figures become final.
    expect(store.completed.map((call) => call.moduleId)).toEqual([...STATS_MODULE_IDS]);
    for (const call of store.completed) {
      expect(call.dayStart.toISOString()).toBe('2026-12-25T00:00:00.000Z');
      expect(call.dayEnd.toISOString()).toBe('2026-12-26T00:00:00.000Z');
    }
  });

  it('rolls the year boundary with UTC arithmetic', async () => {
    const store = fakeStore();
    const result = await runStatsSnapshot({
      store,
      now: () => new Date('2027-01-01T00:30:00Z'),
    });
    expect(result.day).toBe('2027-01-01');
    expect(store.completed[0]?.dayStart.toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(store.completed[0]?.dayEnd.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('schedules daily', () => {
    expect(STATS_SNAPSHOT_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });
});