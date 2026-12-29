import { BACKUP_CREATE_JOB_ID, backupRoutes } from '../backups/routes.js';
import type { AppDeps, Routes } from './context.js';

/**
 * Backup management (#568, #570): admin-only infrastructure — dumps contain
 * the whole database, so listing, downloading, deleting and the schedule
 * settings are configuration operations, not user content. Creation runs as
 * a background job; a settings change re-applies the Redis scheduler.
 */
export function setupBackups(routes: Routes, deps: AppDeps): void {
  routes.admin(
    '/backups',
    backupRoutes({
      service: deps.backupService,
      backupStatus: deps.backupStatus,
      scheduleStore: deps.backupSchedule,
      syncSchedule: deps.syncBackupSchedule,
      // The job is removed as soon as it ends, so one that exists hasn't.
      isQueued: async () => {
        const jobs = await Promise.all(
          deps.queues.map((queue) => queue.getJob(BACKUP_CREATE_JOB_ID)),
        );
        return jobs.some((job) => job !== undefined);
      },
      enqueueJob: deps.enqueueJob,
    }),
  );
}
