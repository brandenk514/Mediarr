import { createModuleVisibilityStore } from '../modules/visibility.js';
import { createAudiobookSettingsStore } from '../audiobooks-scan/settings.js';
import { createListeningStore } from '../progress/listening-store.js';
import { progressRoutes } from '../progress/routes.js';
import { createProgressService } from '../progress/service.js';
import { createProgressStore } from '../progress/store.js';
import { createTitleStore } from '../titles/store.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleAccess } from './module-access.js';

export function createProgress(deps: AppDeps) {
  const store = createProgressStore(deps.db);
  const audiobookSettings = createAudiobookSettingsStore(deps.db);
  const service = createProgressService({
    store,
    listening: createListeningStore(deps.db),
    audiobookPlayedFrom: async () => (await audiobookSettings.get()).playedFromPercent,
    titles: createTitleStore(deps.db),
    undos: deps.store,
    visibility: createModuleVisibilityStore(deps.db),
    mayOpenModule: createModuleAccess(deps),
  });
  return { store, service };
}

/** What each user watched and read, and what to go on with (#607). */
export function setupProgress(routes: Routes, deps: AppDeps): void {
  routes.signedIn('/progress', progressRoutes(createProgress(deps).service));
}
