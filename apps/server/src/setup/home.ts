import { homeRoute } from '../home/routes.js';
import { createHomeService } from '../home/service.js';
import { createHomeStore } from '../home/store.js';
import { createModuleVisibilityStore } from '../modules/visibility.js';
import { createProgressStore } from '../progress/store.js';
import type { AppDeps, Routes } from './context.js';

/** Home (#587): one answer with titles from every module, for any signed-in user. */
export function setupHome(routes: Routes, deps: AppDeps): void {
  routes.signedInGet(
    '/home',
    homeRoute(
      createHomeService({
        store: createHomeStore(deps.db),
        registry: deps.registry,
        visibility: createModuleVisibilityStore(deps.db),
        notInterested: createProgressStore(deps.db).notInterested,
        logger: deps.logger,
      }),
    ),
  );
}
