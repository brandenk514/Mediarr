import { createIndexerStore } from '../indexers/store.js';
import { createIndexerService } from '../indexers/service.js';
import { createIndexerSearchService } from '../indexers/search.js';
import { createIndexerCheckTrigger } from '../jobs/indexer-health.js';
import { indexerRoutes } from '../indexers/routes.js';
import { createIndexerSolverSettingsStore } from '../indexers/solver.js';
import type { AppDeps, Routes } from './context.js';

/** Indexers and searching them. */
export function setupIndexers(routes: Routes, deps: AppDeps): void {
  // Indexer configuration (issue #76) and search fan-out (issue #78):
  // admin-only infrastructure config like media servers — search sources,
  // their encrypted API keys, and the query surface the TV module consumes
  // in-process via ModuleContext.indexerSearch.
  const indexerStore = createIndexerStore(deps.db);
  // The FlareSolverr solver settings (#245) — one store backs the admin
  // API's GET/PUT /solver and the probe/search solver composition.
  const indexerSolverSettings = createIndexerSolverSettingsStore(deps.db);
  routes.admin(
    '/indexers',
    indexerRoutes({
      service: createIndexerService({
        store: indexerStore,
        credentialKey: deps.config.credentialKey,
        solverSettings: indexerSolverSettings,
        requestCheck: createIndexerCheckTrigger(deps.enqueueJob, deps.logger),
      }),
      search: createIndexerSearchService({
        store: indexerStore,
        credentialKey: deps.config.credentialKey,
        solverSettings: indexerSolverSettings,
      }),
      solver: indexerSolverSettings,
    }),
  );
}
