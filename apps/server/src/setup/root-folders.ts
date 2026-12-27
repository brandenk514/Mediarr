import { createRootFolderStore } from '../root-folders/store.js';
import { createRootFolderService } from '../root-folders/service.js';
import { rootFolderRoutes } from '../root-folders/routes.js';
import type { AppDeps, Routes } from './context.js';

/** Where each module's content lives. */
export function setupRootFolders(routes: Routes, deps: AppDeps): void {
  // Root folders say where each module's content lives (issue #22) — likewise
  // admin-only infrastructure configuration. Saves verify that the server
  // can read the path (issues #337, #604).
  routes.admin(
    '/root-folders',
    rootFolderRoutes({
      service: createRootFolderService({
        store: createRootFolderStore(deps.db),
        monitor: deps.rootFolderMonitor,
      }),
    }),
  );
}
