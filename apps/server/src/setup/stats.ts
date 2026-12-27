import { createModuleVisibilityStore } from '../modules/visibility.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { statsRoutes } from '../stats/routes.js';
import { createStatsService } from '../stats/service.js';
import { createStorageCollector } from '../stats/storage.js';
import { createStatsStore } from '../stats/store.js';
import { createSystemStatsService } from '../stats/system.js';
import { systemStatsRoutes } from '../stats/system-routes.js';
import type { AppDeps, Routes } from './context.js';

/**
 * The cross-module statistics surface (M18, #261): top-level infrastructure
 * like the other global routes, because every module feeds it. Mounted for
 * any signed-in user — the Statistics page is user content. The admin-only
 * system stats (#266) mount ahead of these routes: the fixed `/stats/system`
 * path claims the word before the parameterized `/stats/:module` mount can
 * answer for it, and a signed-in non-admin gets the admin gate's 403 there
 * instead of a module 404.
 */
export function setupStats(routes: Routes, deps: AppDeps): void {
  const rootFolders = createRootFolderStore(deps.db);
  routes.admin('/stats/system', systemStatsRoutes({
    service: createSystemStatsService({
      db: deps.db,
      redis: deps.redis,
      queues: deps.queues,
      apiTraffic: deps.apiTraffic,
      // Every configured root folder is measured, hidden modules included
      // (#166): the admin infrastructure view is not a user-facing surface,
      // and a hidden module's folders still fill the disk (#513). The
      // probes run through the process's shared filesystem gate (#604), the
      // same one the root-folder monitor checks with.
      storage: createStorageCollector({
        gate: deps.fsGate,
        listRootFolders: async () =>
          (await rootFolders.list()).map(({ moduleId, path }) => ({ moduleId, path })),
      }),
    }),
  }));

  routes.signedIn('/stats', statsRoutes({
    service: createStatsService({
      store: createStatsStore(deps.db),
      redis: deps.redis,
      registry: deps.registry,
      visibility: createModuleVisibilityStore(deps.db),
    }),
  }));
}