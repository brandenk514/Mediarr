import { backupRoutes } from '../backups/routes.js';
import type { AppDeps, Routes } from './context.js';

/**
 * Backup management (#568): admin-only infrastructure — dumps contain the
 * whole database, so listing, downloading and deleting are configuration
 * operations, not user content. Creation runs as a background job.
 */
export function setupBackups(routes: Routes, deps: AppDeps): void {
  routes.admin(
    '/backups',
    backupRoutes({
      service: deps.backupService,
      backupStatus: deps.backupStatus,
      enqueueJob: deps.enqueueJob,
    }),
  );
}