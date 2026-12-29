import type { BackupLastResultDto, BackupOrigin } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import { BackupError, type BackupService } from './service.js';
import type { BackupScheduleStore } from './settings.js';
import type { BackupStatusStore } from './status.js';

/**
 * The worker's backup handler (#568, #570): the create request answers 202
 * before the dump runs, so the outcome has to outlive the job — every
 * attempt is recorded as the last result in settings, where the status API
 * returns it for the admin (#570 and #571 read it from there; the recorded
 * origin lets #571 tell a SCHEDULED failure from a manual one).
 *
 * Every failure fails the job — a static BackupError code or anything
 * unexpected — so the queue counts it as failed and the outcome recording
 * (#514) can never show a failed backup as completed. The settings record
 * keeps only the static code (a generic one for anything unexpected), so no
 * error message can leak into settings, and the queue's `lastErrorCode`
 * carries the same reason, such as `disk_full`. A settings write that fails
 * must not turn a finished backup into a failed job — it only warns. A run
 * skipped while a dump is in progress is not a failure and keeps answering
 * normally.
 *
 * #570 adds three behaviors on top:
 * - Jobs carry an origin ('scheduled' from the scheduler, manual for
 *   everything else). The service stamps it into the manifest, and
 *   retention counts scheduled backups by it.
 * - A scheduled slot that lands while a dump runs is SKIPPED, not failed:
 *   the running dump is itself a fresh backup, and recording a failure
 *   would make #571 cry wolf over a schedule that did run. A manual
 *   trigger keeps its recorded outcome — the admin asked for one and
 *   deserves to see that it did not run (#570 acceptance).
 * - After a successful SCHEDULED backup — and only then (#570 review: a
 *   manual "back up now" must never trim the schedule's history, even with
 *   the schedule turned off) — retention removes the oldest SCHEDULED
 *   backups beyond the configured keep count, and skips the whole pass
 *   when the stored schedule is unreadable rather than acting on its
 *   default (#570 review: an admin keeping 30 must not lose 23 backups to
 *   a corrupted row). Manual backups, dumps listed by their file alone,
 *   and manifests from before #570 are never counted and never removed; a
 *   failed backup removes nothing at all.
 */
export interface BackupJobDeps {
  service: Pick<BackupService, 'create' | 'list' | 'remove'>;
  status: BackupStatusStore;
  /** The schedule settings — the strict read, so retention skips on a row
   * it cannot read — and the last scheduled run marker (#570). */
  scheduleStore: Pick<BackupScheduleStore, 'getStoredSchedule' | 'setLastScheduledRun'>;
  logger: Pick<Logger, 'warn' | 'info'>;
  now?: () => Date;
}

export function createBackupJob(
  deps: BackupJobDeps,
): (job?: { data?: { origin?: unknown } }) => Promise<void> {
  const now = deps.now ?? (() => new Date());
  const record = async (
    ok: boolean,
    code: string | null,
    origin: BackupOrigin,
  ): Promise<void> => {
    const result: BackupLastResultDto = { at: now().toISOString(), ok, code, origin };
    try {
      await deps.status.set(result);
    } catch {
      deps.logger.warn(
        { code: 'backup_result_unrecorded' },
        'Could not store the backup result',
      );
    }
  };
  /** The marker write is best-effort: a failed write must not turn a
   * finished backup into a failed job — it costs at most one catch-up
   * decision at the next boot (#570). */
  const markScheduledRun = async (): Promise<void> => {
    try {
      await deps.scheduleStore.setLastScheduledRun(now().toISOString());
    } catch {
      deps.logger.warn(
        { code: 'backup_run_unrecorded' },
        'Could not record the scheduled backup run',
      );
    }
  };
  /**
   * Removes the oldest scheduled backups beyond `keep` (#570). list() is
   * newest first, so everything past the cutoff is the oldest. The schedule
   * is read per run: lowering keep takes effect at the next good scheduled
   * backup — and only then (#570 acceptance). An unreadable or missing row
   * skips the pass and says so, instead of trimming to the default keep
   * count nobody chose (#570 review). One failed removal warns and moves
   * on: the backup that triggered the cleanup already succeeded.
   */
  const enforceRetention = async (): Promise<void> => {
    const schedule = await deps.scheduleStore.getStoredSchedule();
    if (schedule === null) {
      deps.logger.warn(
        { code: 'backup_retention_unreadable' },
        'Backup retention skipped: the stored schedule is unreadable',
      );
      return;
    }
    const scheduled = (await deps.service.list()).filter(
      (backup) => backup.origin === 'scheduled',
    );
    for (const backup of scheduled.slice(schedule.keep)) {
      try {
        await deps.service.remove(backup.name);
      } catch {
        deps.logger.warn(
          { code: 'backup_retention_failed' },
          'Could not remove an expired scheduled backup',
        );
      }
    }
  };
  return async (job) => {
    const origin: BackupOrigin = job?.data?.origin === 'scheduled' ? 'scheduled' : 'manual';
    try {
      await deps.service.create(origin);
      if (origin === 'scheduled') {
        // The slot is spent even if the dump itself was slow: the catch-up
        // must not re-run it at the next boot.
        await markScheduledRun();
        // Retention is the schedule's own chore (#570 review): only a
        // successful SCHEDULED backup trims the scheduled history — a
        // manual "back up now" must not remove scheduled backups, even
        // with the schedule turned off.
        try {
          await enforceRetention();
        } catch {
          deps.logger.warn(
            { code: 'backup_retention_skipped' },
            'Could not enforce the backup retention',
          );
        }
      }
      // Last: the settings page reads the list again when this result changes
      // (#571), and must not get backups that retention is about to remove.
      await record(true, null, origin);
    } catch (error) {
      if (error instanceof BackupError && error.code === 'backup_in_progress') {
        if (origin === 'scheduled') {
          await markScheduledRun();
          deps.logger.info(
            { code: 'backup_skipped_in_progress' },
            'Scheduled backup skipped: a dump is already running',
          );
        } else {
          deps.logger.warn({ code: error.code }, 'Backup job failed');
          await record(false, error.code, origin);
        }
        // A skipped run is not a failed job: the dump that is running IS a
        // fresh backup (#570), so the queue must answer normally and record
        // no outcome failure over it.
        return;
      }
      const code = error instanceof BackupError ? error.code : 'backup_failed';
      deps.logger.warn({ code }, 'Backup job failed');
      await record(false, code, origin);
      if (origin === 'scheduled') {
        // The attempt happened: the slot counts as spent, so a restart does
        // not run it again as a catch-up. The next slot tries again.
        await markScheduledRun();
      }
      // The failure must reach the queue as one (#514): the worker's failed
      // event is what the outcome recording counts, so swallowing a
      // BackupError here would show a failed backup as completed. The
      // static code rides along as lastErrorCode, and the one-attempt
      // default keeps the dump from being retried before the admin fixes
      // the cause.
      throw error;
    }
  };
}