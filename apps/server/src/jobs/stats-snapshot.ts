import { STATS_MODULE_IDS, type StatsModuleId } from '../stats/store.js';

/** How often the daily stats snapshot runs (#263). */
export const STATS_SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The store halves the snapshot job drives (#263): record one module's
 * day row, complete a closed day's grabbed figures, and find a module's
 * latest recorded day before a bound. The job itself owns only the UTC
 * day arithmetic — every definition stays in the store, with the live
 * stats' rules.
 */
export interface StatsSnapshotStore {
  recordDailySnapshot(
    moduleId: StatsModuleId,
    now: Date,
    dayStart: Date,
    dayEnd: Date,
  ): Promise<void>;
  completeDailyGrabs(moduleId: StatsModuleId, dayStart: Date, dayEnd: Date): Promise<void>;
  /**
   * The module's latest recorded day, 'YYYY-MM-DD', strictly before
   * `beforeDay`; null when none exists (#263). The job completes that
   * day's grabbed figures, so the last recorded day closes after a
   * longer stop too — not only yesterday.
   */
  latestRecordedDay(moduleId: StatsModuleId, beforeDay: string): Promise<string | null>;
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
 * module for the current UTC day, plus the grabbed figures of the most
 * recent recorded day before it completed. The job runs part-way through
 * a day, so the current day's grabbed window is still open at the run —
 * the next run recomputes that window now that it is closed and completes
 * the row, while the row's other columns stay as this run recorded them.
 * The completed day is the most recent recorded day before today, not
 * blindly yesterday: after a longer stop it is the last day the job
 * recorded, so that row's window closes too instead of keeping the grabs
 * up to its own run. Upsert-on-day keeps a rerun idempotent. Every module
 * records, hidden ones included, so un-hiding one leaves no gap in its
 * charts; the upsert's unique (module, day) key is what makes the whole
 * run safe to repeat.
 */
export async function runStatsSnapshot(deps: StatsSnapshotDeps): Promise<StatsSnapshotResult> {
  const now = deps.now ? deps.now() : new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  const todayKey = dayStart.toISOString().slice(0, 10);
  for (const moduleId of STATS_MODULE_IDS) {
    await deps.store.recordDailySnapshot(moduleId, now, dayStart, dayEnd);
    // Complete the most recent row before today — the query answers the
    // day key, and this run's own row for today sits outside the bound.
    const latestDay = await deps.store.latestRecordedDay(moduleId, todayKey);
    if (latestDay !== null) {
      const latestStart = new Date(`${latestDay}T00:00:00.000Z`);
      await deps.store.completeDailyGrabs(
        moduleId,
        latestStart,
        new Date(latestStart.getTime() + DAY_MS),
      );
    }
  }
  return { day: todayKey, modules: STATS_MODULE_IDS.length };
}