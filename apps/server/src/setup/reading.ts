import { createMediaFileAccess } from '../media-files/access.js';
import { createProgressStore } from '../progress/store.js';
import { readingRoutes } from '../reading/routes.js';
import { createReadingStore } from '../reading/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleAccess } from './module-access.js';

/** Reading books from the media folders (issue #440). */
export function setupReading(routes: Routes, deps: AppDeps): void {
  routes.signedIn(
    '/reading',
    readingRoutes({
      store: createReadingStore(deps.db),
      progress: createProgressStore(deps.db),
      access: createMediaFileAccess({
        rootFolderStore: createRootFolderStore(deps.db),
        gate: deps.fsGate,
      }),
      mayOpenModule: createModuleAccess(deps),
      logger: deps.logger,
    }),
  );
}
