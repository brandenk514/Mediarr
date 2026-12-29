import { JOB_NAMES } from '@mediarr/queue';
import type { LibraryScanSettings } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { LibraryScanTrigger } from './jobs.js';

/**
 * The scheduled library scan (issue #647): turns the settings row into a
 * BullMQ job scheduler on the scans' own queue, and runs the sweep the
 * scheduler fires — a scan of every root folder, one schedule for every
 * media type.
 *
 * The settings row is the source of truth; Redis holds only the scheduler,
 * re-applied at boot and after every settings write, the way the backup
 * schedule's is (#570). Unlike the backup's there is no boot catch-up: a
 * scan slot missed while Mediarr was off costs at most one interval of
 * staleness, the scans are idempotent, and an admin can start one from the
 * API at any time (#647).
 *
 * The cron pattern carries no timezone: cron-parser reads it in the
 * server's timezone — the container's timezone, UTC unless the deployment
 * sets TZ — the same clock the backup schedule's pattern uses (#570).
 */

/** The BullMQ job scheduler id — the job name, like every other scheduler. */
export const LIBRARY_SCAN_SCHEDULER_ID = JOB_NAMES.libraryScanSweep;

/** 'every12hours' runs on an interval; the settings' time does not apply. */
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

/**
 * The slice of the queue this module uses, so the schedule logic is
 * testable against a fake (the injectable-deps posture of #568).
 */
export interface LibraryScanSchedulerQueue {
  upsertJobScheduler(
    jobSchedulerId: string,
    repeatOpts: { pattern: string } | { every: number },
    jobTemplate: {
      name?: string;
      data?: unknown;
      opts?: { removeOnComplete?: boolean; removeOnFail?: boolean };
    },
  ): Promise<unknown>;
  removeJobScheduler(jobSchedulerId: string): Promise<unknown>;
}

/** 'HH:MM' → the cron minute and hour fields. */
function cronTimeFields(time: string): string {
  const [hour, minute] = time.split(':');
  return `${Number(minute)} ${Number(hour)}`;
}

/**
 * The settings' schedule as a BullMQ repeat option: a cron pattern for
 * 'daily' and 'weekly' (minute hour day-of-month month day-of-week), and an
 * interval for 'every12hours'.
 */
export function scheduleToRepeat(
  schedule: LibraryScanSettings['schedule'],
): { pattern: string } | { every: number } {
  if (schedule.frequency === 'every12hours') {
    return { every: TWELVE_HOURS_MS };
  }
  const fields = cronTimeFields(schedule.time);
  return {
    pattern:
      schedule.frequency === 'weekly'
        ? `${fields} * * ${schedule.dayOfWeek}`
        : `${fields} * * *`,
  };
}

/**
 * Re-applies the Redis scheduler from the settings (issue #647): enabled →
 * an upsert whose repeat option replaces any old pending slot; disabled
 * ('manual only') → a removal that takes the pending delayed job with it.
 *
 * One BullMQ job-scheduler behaviour to know: switching TO the interval
 * schedule ('every12hours') runs a sweep immediately — the first job of a
 * new interval scheduler is due at once — while the cron schedules ('daily',
 * 'weekly') only ever register a future slot, and re-applying the same
 * option changes nothing. The scans are idempotent and the queue's dedupe
 * collapses a burst into one, so switching the frequency costs an early
 * sweep, never a pile-up.
 */
export async function syncLibraryScanSchedule(
  queue: LibraryScanSchedulerQueue,
  settings: LibraryScanSettings,
): Promise<void> {
  if (!settings.schedule.enabled) {
    await queue.removeJobScheduler(LIBRARY_SCAN_SCHEDULER_ID);
    return;
  }
  await queue.upsertJobScheduler(
    LIBRARY_SCAN_SCHEDULER_ID,
    scheduleToRepeat(settings.schedule),
    {
      name: JOB_NAMES.libraryScanSweep,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
}

export interface LibraryScanSweepDeps {
  rootFolders: Pick<RootFolderStore, 'list'>;
  trigger: Pick<LibraryScanTrigger, 'scan'>;
  logger: Pick<Logger, 'info' | 'warn'>;
}

export interface LibraryScanSweepSummary {
  /** Root folders the sweep asked for a scan of. */
  folders: number;
  /** Of those, the ones whose scan could not be queued. */
  failed: number;
}

/**
 * The scheduled sweep: a scan of every root folder, the way the manual
 * trigger answers. One folder that cannot be queued is logged and the rest
 * still go — the queue's dedupe ids collapse a sweep into a scan that is
 * already waiting or running (#637), so a sweep next to a manual scan costs
 * nothing extra.
 */
export async function runLibraryScanSweep(deps: LibraryScanSweepDeps): Promise<LibraryScanSweepSummary> {
  const folders = await deps.rootFolders.list();
  let failed = 0;
  for (const { id } of folders) {
    try {
      await deps.trigger.scan(id);
    } catch {
      failed += 1;
      deps.logger.warn({ rootFolderId: id }, 'Scheduled library scan could not be queued');
    }
  }
  const summary: LibraryScanSweepSummary = { folders: folders.length, failed };
  if (failed === 0) {
    deps.logger.info(summary, 'Scheduled library scan started for every root folder');
  } else {
    deps.logger.warn(summary, 'Scheduled library scan only partly started');
  }
  return summary;
}