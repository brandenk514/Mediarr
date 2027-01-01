import { audiobookEditRoutes } from '../audiobooks-edit/routes.js';
import { createAudiobookEditStore } from '../audiobooks-edit/store.js';
import { audiobookScanRoutes } from '../audiobooks-scan/routes.js';
import { createAudiobookSettingsStore } from '../audiobooks-scan/settings.js';
import { createAudiobookScanStore } from '../audiobooks-scan/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';

/** The audiobook scan (#404) and editing (#408): admins only — the trigger
 * that starts the library scans of the audiobook root folders, the
 * single-book rescan, the settings the folder naming reads, and the hand
 * corrections to the books and the credits behind them. The grouping itself
 * runs on its own queue, after the scans complete (#404). */
export function setupAudiobooks(routes: Routes, deps: AppDeps): void {
  // The scan router goes first: it owns PUT /settings, and the edit
  // router's PUT /:bookId would swallow it.
  const scanStore = createAudiobookScanStore(deps.db);
  routes.admin(
    '/audiobooks',
    audiobookScanRoutes({
      rootFolderStore: createRootFolderStore(deps.db),
      libraryScanTrigger: deps.libraryScanTrigger,
      settings: createAudiobookSettingsStore(deps.db),
      store: scanStore,
    }),
  );
  routes.admin(
    '/audiobooks',
    audiobookEditRoutes({
      store: createAudiobookEditStore(deps.db),
      // A corrected play order rescans the book, so its chapters follow
      // the order that plays (#408 review).
      rescan: scanStore,
      libraryScanTrigger: deps.libraryScanTrigger,
    }),
  );
}