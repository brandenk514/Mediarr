import { describe, expect, it } from 'vitest';
import { STATS_MODULE_IDS } from '../stats/store.js';
import {
  STATS_SNAPSHOT_INTERVAL_MS,
  runStatsSnapshot,
  type StatsSnapshotStore,
} from './stats-snapshot.js';

/**
 * The daily snapshot job (#263) against a fake store: the UTC day
 * arithmetic and the per-module record + latest-recorded-day completion
 * order. The rollup SQL itself lives in the stats store, whose tests own
 * it.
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

interface LatestCall {
  moduleId: string;
  beforeDay: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The store's normal-operation stand-in for the latest-day query: the day
 * before the bound the job asked with — yesterday for a run that records
 * today. A test overrides it to stand in for a stop or a fresh install.
 */
function previousDayOf(_moduleId: string, beforeDay: string): string | null {
  return new Date(new Date(`${beforeDay}T00:00:00.000Z`).getTime() - DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function fakeStore(
  latestDay: (moduleId: string, beforeDay: string) => string | null = previousDayOf,
): StatsSnapshotStore & {
  recorded: RecordedCall[];
  completed: CompletedCall[];
  latest: LatestCall[];
} {
  const recorded: RecordedCall[] = [];
  const completed: CompletedCall[] = [];
  const latest: LatestCall[] = [];
  return {
    recorded,
    completed,
    latest,
    async recordDailySnapshot(moduleId, now, dayStart, dayEnd) {
      recorded.push({ moduleId, now, dayStart, dayEnd });
    },
    async completeDailyGrabs(moduleId, dayStart, dayEnd) {
      completed.push({ moduleId, dayStart, dayEnd });
    },
    async latestRecordedDay(moduleId, beforeDay) {
      latest.push({ moduleId, beforeDay });
      return latestDay(moduleId, beforeDay);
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

  it('completes the last recorded day after a longer stop, not yesterday (#263 review)', async () => {
    // Mediarr was off from 2026-12-24 through 2026-12-25, so the most
    // recent row before today is the one the job recorded on 2026-12-23.
    // That row's window is closed by now: completing only yesterday would
    // match no row and leave 2026-12-23's grabs at their own run's
    // figures, missing the rest of that day.
    const store = fakeStore(() => '2026-12-23');
    const result = await runStatsSnapshot({
      store,
      now: () => new Date('2026-12-26T15:30:00Z'),
    });
    expect(result.day).toBe('2026-12-26');
    // The bound is today for every module — the run's own rows sit outside it.
    expect(store.latest).toHaveLength(STATS_MODULE_IDS.length);
    for (const call of store.latest) {
      expect(call.beforeDay).toBe('2026-12-26');
    }
    for (const call of store.completed) {
      expect(call.dayStart.toISOString()).toBe('2026-12-23T00:00:00.000Z');
      expect(call.dayEnd.toISOString()).toBe('2026-12-24T00:00:00.000Z');
    }
  });

  it('records without completing when no earlier day exists', async () => {
    // A fresh install's first run: today's rows are recorded and the
    // latest-day query answers null — no earlier row exists, and none is
    // invented for the window.
    const store = fakeStore(() => null);
    const result = await runStatsSnapshot({
      store,
      now: () => new Date('2026-12-26T15:30:00Z'),
    });
    expect(result).toEqual({ day: '2026-12-26', modules: STATS_MODULE_IDS.length });
    expect(store.recorded).toHaveLength(STATS_MODULE_IDS.length);
    expect(store.completed).toEqual([]);
  });

  it('schedules daily', () => {
    expect(STATS_SNAPSHOT_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });
});