import { createDbLibrarySearch } from '../library-search/library-search.js';
import { searchRoute } from '../library-search/routes.js';
import { createSearchService } from '../library-search/service.js';
import { createModuleVisibilityStore } from '../modules/visibility.js';
import { createTitleStore } from '../titles/store.js';
import type { AppDeps, Routes } from './context.js';

/** One search for the whole library (#588), for any signed-in user. */
export function setupSearch(routes: Routes, deps: AppDeps): void {
  routes.signedInGet(
    '/search',
    searchRoute(
      createSearchService({
        librarySearch: createDbLibrarySearch(deps.db),
        titles: createTitleStore(deps.db),
        registry: deps.registry,
        visibility: createModuleVisibilityStore(deps.db),
      }),
    ),
  );
}
