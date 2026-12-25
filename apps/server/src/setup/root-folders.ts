import { createRootFolderStore } from '../root-folders/store.js';
import { createRootFolderService } from '../root-folders/service.js';
import { createBoundedProbe, probeRootFolderPath } from '../root-folders/path-probe.js';
import { rootFolderRoutes } from '../root-folders/routes.js';
import type { AppDeps, Routes } from './context.js';

/** Where each module's content lives. */
export function setupRootFolders(routes: Routes, deps: AppDeps): void {
  // Root folders say where each module's content lives (issue #22) — likewise
  // admin-only infrastructure configuration. Saves verify the path exists and
  // is writable from the server container (issue #337).
  routes.admin(
    '/root-folders',
    rootFolderRoutes({
      service: createRootFolderService({
        store: createRootFolderStore(deps.db),
        probePath: createBoundedProbe(probeRootFolderPath),
      }),
    }),
  );
}
