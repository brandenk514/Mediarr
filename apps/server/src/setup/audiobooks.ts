import { audiobookScanRoutes } from '../audiobooks-scan/routes.js';
import { createAudiobookSettingsStore } from '../audiobooks-scan/settings.js';
import { createAudiobookScanStore } from '../audiobooks-scan/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';

/** The audiobook scan (#404): admins only — the trigger that starts the
 * library scans of the audiobook root folders, the single-book rescan, and
 * the settings the folder naming reads. The grouping itself runs on its own
 * queue, after the scans complete (#404). */
export function setupAudiobooks(routes: Routes, deps: AppDeps): void {
  routes.admin(
    '/audiobooks',
    audiobookScanRoutes({
      rootFolderStore: createRootFolderStore(deps.db),
      libraryScanTrigger: deps.libraryScanTrigger,
      settings: createAudiobookSettingsStore(deps.db),
      store: createAudiobookScanStore(deps.db),
    }),
  );
}