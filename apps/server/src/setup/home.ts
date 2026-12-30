import { homeRoute } from '../home/routes.js';
import { createHomeService } from '../home/service.js';
import { createHomeStore } from '../home/store.js';
import { createModuleVisibilityStore } from '../modules/visibility.js';
import type { AppDeps, Routes } from './context.js';
import { createProgress } from './progress.js';

/** Home (#587): one answer with titles from every module, for any signed-in user. */
export function setupHome(routes: Routes, deps: AppDeps): void {
  const progress = createProgress(deps);
  routes.signedInGet(
    '/home',
    homeRoute(
      createHomeService({
        store: createHomeStore(deps.db),
        registry: deps.registry,
        visibility: createModuleVisibilityStore(deps.db),
        progress: progress.service,
        notInterested: progress.store.notInterested,
        logger: deps.logger,
      }),
    ),
  );
}
