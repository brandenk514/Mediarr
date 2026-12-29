import { createModuleVisibilityStore } from '../modules/visibility.js';
import { progressRoutes } from '../progress/routes.js';
import { createProgressService } from '../progress/service.js';
import { createProgressStore } from '../progress/store.js';
import { createTitleStore } from '../titles/store.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleAccess } from './module-access.js';

/** What each user watched and read, and what to go on with (#607). */
export function setupProgress(routes: Routes, deps: AppDeps): void {
  routes.signedIn(
    '/progress',
    progressRoutes(
      createProgressService({
        store: createProgressStore(deps.db),
        titles: createTitleStore(deps.db),
        undos: deps.store,
        visibility: createModuleVisibilityStore(deps.db),
        mayOpenModule: createModuleAccess(deps),
      }),
    ),
  );
}
