import { STATS_MODULE_IDS, type StatsModuleId } from '../stats/store.js';

/** How often the daily stats snapshot runs (#263). */
export const STATS_SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The two write halves of the stats store the snapshot job drives (#263):
 * record one module's day row, complete a closed day's grabbed figures.
 * The job itself owns only the UTC day arithmetic — every definition
 * stays in the store, with the live stats' rules.
 */
export interface StatsSnapshotStore {
  recordDailySnapshot(
    moduleId: StatsModuleId,
    now: Date,
    dayStart: Date,
    dayEnd: Date,
  ): Promise<void>;
  completeDailyGrabs(moduleId: StatsModuleId, dayStart: Date, dayEnd: Date): Promise<void>;
}

export interface StatsSnapshotDeps {
  store: StatsSnapshotStore;
  /** Injectable clock — the UTC day bounds are otherwise real time. */
  now?: () => Date;
}

export interface StatsSnapshotResult {
  /** The UTC day recorded, 'YYYY-MM-DD'. */
  day: string;
  /** How many modules the run recorded. */
  modules: number;
}

/**
 * The daily library-stats snapshot (#263): one library_stats_daily row per
 * module for the current UTC day, plus the previous day's grabbed figures
 * completed. The job runs part-way through a day, so the current day's
 * grabbed window is still open at the run — the next run recomputes that
 * window now that it is closed and completes the row, while the row's
 * other columns stay as this run recorded them. Upsert-on-day keeps a
 * rerun idempotent. Every module records, hidden ones included, so
 * un-hiding one leaves no gap in its charts; the upsert's unique
 * (module, day) key is what makes the whole run safe to repeat.
 */
export async function runStatsSnapshot(deps: StatsSnapshotDeps): Promise<StatsSnapshotResult> {
  const now = deps.now ? deps.now() : new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  const prevDayStart = new Date(dayStart.getTime() - DAY_MS);
  for (const moduleId of STATS_MODULE_IDS) {
    await deps.store.recordDailySnapshot(moduleId, now, dayStart, dayEnd);
    await deps.store.completeDailyGrabs(moduleId, prevDayStart, dayStart);
  }
  return { day: dayStart.toISOString().slice(0, 10), modules: STATS_MODULE_IDS.length };
}