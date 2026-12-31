import { libraryScanRoutes } from '../library-scan/routes.js';
import { createLibraryScanSettingsStore } from '../library-scan/settings.js';
import { createLibraryScanStore } from '../library-scan/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';

/** Looking for media files in the root folders (issues #637, #647): admins
 * only — the status and the triggers, and the schedule and watching settings
 * that decide when they run on their own. */
export function setupLibraryScans(routes: Routes, deps: AppDeps): void {
  routes.admin(
    '/library-scans',
    libraryScanRoutes({
      rootFolderStore: createRootFolderStore(deps.db),
      store: createLibraryScanStore(deps.db),
      trigger: deps.libraryScanTrigger,
      control: deps.libraryScanControl,
      settings: createLibraryScanSettingsStore(deps.db),
      syncSettings: deps.syncLibraryScanSettings,
    }),
  );
}
