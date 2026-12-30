import { createLibraryStatusStore } from '@mediarr/module-discover';
import { createModuleVisibilityStore } from '../modules/visibility.js';
import { watchlistRoutes } from '../watchlist/routes.js';
import { createWatchlistService } from '../watchlist/service.js';
import { createWatchlistStore } from '../watchlist/store.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleAccess } from './module-access.js';

/** The titles that each user wants to remember (#533). */
export function setupWatchlist(routes: Routes, deps: AppDeps): void {
  const { movieMetadataProvider, tvMetadataProvider } = deps.metadataProviders;
  routes.signedIn(
    '/watchlist',
    watchlistRoutes(
      createWatchlistService({
        store: createWatchlistStore(deps.db),
        library: createLibraryStatusStore(deps.db),
        undos: deps.store,
        movieMetadataProvider,
        tvMetadataProvider,
        visibility: createModuleVisibilityStore(deps.db),
        mayOpenModule: createModuleAccess(deps),
      }),
    ),
  );
}
