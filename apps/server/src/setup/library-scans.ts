import { libraryScanRoutes } from '../library-scan/routes.js';
import { createLibraryScanStore } from '../library-scan/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';

/** Looking for media files in the root folders (issue #637): admins only. */
export function setupLibraryScans(routes: Routes, deps: AppDeps): void {
  routes.admin(
    '/library-scans',
    libraryScanRoutes({
      rootFolderStore: createRootFolderStore(deps.db),
      store: createLibraryScanStore(deps.db),
      trigger: deps.libraryScanTrigger,
    }),
  );
}
