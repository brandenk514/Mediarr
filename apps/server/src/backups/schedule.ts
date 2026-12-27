import { JOB_NAMES, type JobName } from '@mediarr/queue';
import type { BackupSchedule } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import { BACKUP_CREATE_JOB_ID } from './routes.js';
import type { BackupScheduleStore } from './settings.js';

/**
 * The backup schedule (#570): turns the settings row into a BullMQ job
 * scheduler, keeps Redis in step with the settings, and runs one catch-up
 * backup when a slot came due while Mediarr was off — measured from the
 * later of the last scheduled run and the moment the schedule was last
 * turned on or changed (#570 review), so a schedule that never ran still
 * gets its first backup after the start.
 *
 * The settings row is the source of truth; Redis holds only the scheduler.
 * Every boot re-applies it and every settings write re-applies it: BullMQ
 * removes a scheduler's pending job when the scheduler is removed or
 * re-timed, so neither a disabled nor a changed schedule leaves an old slot
 * behind — in Redis or after a restart (#570 acceptance).
 *
 * The cron pattern carries no timezone: cron-parser reads it in the
 * server's timezone — the same clock latestSlotAtOrBefore computes slots in,
 * and the clock docs/operations/backups.md tells the admin to set TZ for.
 */

/** The BullMQ job scheduler id — the job name, like every other scheduler. */
export const BACKUP_SCHEDULER_ID = JOB_NAMES.backupCreate;

/**
 * The slice of the queue this module uses, so the schedule logic is
 * testable against a fake (the injectable-deps posture of #568).
 */
export interface BackupSchedulerQueue {
  upsertJobScheduler(
    jobSchedulerId: string,
    repeatOpts: { pattern: string },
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

/** The schedule as a 5-field cron pattern (minute hour day-of-month month
 * day-of-week). */
export function scheduleToCronPattern(schedule: BackupSchedule): string {
  const fields = cronTimeFields(schedule.time);
  return schedule.frequency === 'weekly'
    ? `${fields} * * ${schedule.dayOfWeek}`
    : `${fields} * * *`;
}

/**
 * The most recent scheduled slot at or before `now`, in the server's
 * timezone — or null when one cannot be found within the window scanned (a
 * weekly schedule always yields one within seven days).
 */
export function latestSlotAtOrBefore(schedule: BackupSchedule, now: Date): Date | null {
  const [hour, minute] = schedule.time.split(':').map(Number);
  const at = (dayOffset: number): Date =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOffset, hour, minute, 0, 0);
  if (schedule.frequency === 'daily') {
    const today = at(0);
    return today <= now ? today : at(1);
  }
  // Eight candidates: when today IS the matching weekday but its slot has
  // not come yet, the last one is a full seven days back.
  for (let back = 0; back <= 7; back += 1) {
    const candidate = at(back);
    if (candidate.getDay() === schedule.dayOfWeek && candidate <= now) {
      return candidate;
    }
  }
  return null;
}

/**
 * True when a slot came due after `sinceIso` — the "Mediarr was off at the
 * scheduled time" case (#570). Boot passes the catch-up floor: the later of
 * the last scheduled run and the moment the schedule was last turned on or
 * changed (#570 review). An unreadable marker reads as "no catch-up": the
 * schedule's own next slot still comes.
 */
export function missedScheduledSlot(
  schedule: BackupSchedule,
  sinceIso: string,
  now: Date,
): boolean {
  const since = new Date(sinceIso);
  if (Number.isNaN(since.getTime())) {
    return false;
  }
  const slot = latestSlotAtOrBefore(schedule, now);
  return slot !== null && slot.getTime() > since.getTime();
}

/**
 * The floor a missed slot must be past (#570 review): the later of the two
 * stored markers — when the last scheduled run finished and when the
 * schedule was last turned on or changed. A slot before either is not one
 * this schedule missed: before the change the old schedule's run covered
 * it, and before the turn-on the schedule did not exist. Null when neither
 * marker is readable — with no evidence to compare against, the schedule's
 * own next slot comes.
 */
function catchUpFloor(changedAt: string | null, lastRun: string | null): string | null {
  const timeOf = (marker: string | null): number => {
    const time = marker === null ? Number.NaN : new Date(marker).getTime();
    return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
  };
  const changedTime = timeOf(changedAt);
  const lastTime = timeOf(lastRun);
  if (changedTime === Number.NEGATIVE_INFINITY && lastTime === Number.NEGATIVE_INFINITY) {
    return null;
  }
  return changedTime >= lastTime ? changedAt : lastRun;
}

/**
 * Re-applies the Redis scheduler from the settings (#570): enabled → an
 * upsert whose new pattern replaces any old pending slot; disabled → a
 * removal that takes the pending delayed job with it.
 */
export async function syncBackupSchedule(
  queue: BackupSchedulerQueue,
  schedule: BackupSchedule,
): Promise<void> {
  if (!schedule.enabled) {
    await queue.removeJobScheduler(BACKUP_SCHEDULER_ID);
    return;
  }
  await queue.upsertJobScheduler(
    BACKUP_SCHEDULER_ID,
    { pattern: scheduleToCronPattern(schedule) },
    {
      name: JOB_NAMES.backupCreate,
      data: { origin: 'scheduled' },
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
}

export interface BootBackupScheduleDeps {
  store: BackupScheduleStore;
  sync(schedule: BackupSchedule): Promise<void>;
  enqueueJob(
    jobName: JobName,
    data: unknown,
    opts: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
  ): Promise<string>;
  now?: () => Date;
  logger: Pick<Logger, 'info' | 'warn'>;
}

/**
 * The boot half (#570): reconcile the scheduler with the settings, then run
 * one catch-up backup when a slot came due while the server was off —
 * measured from the catch-up floor, the later of the last scheduled run and
 * the schedule's turn-on/change time (#570 review), so an install that is
 * off at the scheduled time gets its first backup after the start even
 * though no scheduled run ever finished. The enqueue reuses the manual
 * trigger's fixed job id, so a catch-up that overlaps a pending manual
 * backup collapses into that one instead of queueing a second dump; the
 * service's running guard is the backstop when the two overlap mid-run (the
 * job skips, it does not fail — #570).
 */
export async function bootBackupSchedule(deps: BootBackupScheduleDeps): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const schedule = await deps.store.getSchedule();
  try {
    await deps.sync(schedule);
  } catch {
    // A queue that is down at boot must not stop the server — the docs
    // promise it (#570 review): the next boot, or the next settings change,
    // re-applies the schedule.
    deps.logger.warn(
      { code: 'backup_schedule_unsynced' },
      'Could not re-apply the backup schedule',
    );
  }
  if (!schedule.enabled) {
    return;
  }
  const lastRun = await deps.store.getLastScheduledRun();
  const changedAt = await deps.store.getScheduleChangedAt();
  const floor = catchUpFloor(changedAt, lastRun);
  if (floor === null || !missedScheduledSlot(schedule, floor, now())) {
    return;
  }
  try {
    await deps.enqueueJob(
      JOB_NAMES.backupCreate,
      { origin: 'scheduled' },
      { jobId: BACKUP_CREATE_JOB_ID, removeOnComplete: true, removeOnFail: true },
    );
    deps.logger.info(
      'Queued a catch-up backup: a scheduled slot came due while Mediarr was off',
    );
  } catch {
    // A queue that is down at boot must not stop the server; the next slot
    // — or the next boot — tries again.
    deps.logger.warn({ code: 'backup_catchup_unqueued' }, 'Could not queue the catch-up backup');
  }
}