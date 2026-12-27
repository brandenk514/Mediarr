import { backupRoutes } from '../backups/routes.js';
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
      enqueueJob: deps.enqueueJob,
    }),
  );
}