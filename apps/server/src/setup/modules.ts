import { redactPathsForUsers } from '../media-files/redact-paths.js';
import { createModuleVisibilityStore } from '../modules/visibility.js';
import { moduleVisibilityRoutes } from '../modules/visibility-routes.js';
import type { AppDeps, Routes } from './context.js';

/** The module list, which modules are shown, and each module's own routes. */
export function setupModules(routes: Routes, deps: AppDeps): void {
  routes.signedInGet('/modules', (_req, res) => {
    res.json(deps.registry.list());
  });
  // Module visibility (#166): the global hidden-module list — a
  // presentational preference applied to every user (the issue decision).
  // Any signed-in user reads it; the web filters its navigation
  // and settings tabs from it. The PUT re-applies requireAdmin
  // route-locally. Mounted ahead of the trailing /modules/:id loop so the
  // exact path wins over a module-id match.
  routes.signedIn(
    '/modules/visibility',
    moduleVisibilityRoutes({ store: createModuleVisibilityStore(deps.db) }),
  );
  for (const { id, router } of deps.registry.mounts(deps.moduleCtx)) {
    // Module data is user-scoped content; nothing under /modules is public.
    routes.signedIn(`/modules/${id}`, redactPathsForUsers, router);
  }
}
