import { createArtworkCache } from '../artwork/cache.js';
import { artworkRoutes } from '../artwork/routes.js';
import { createArtworkStore } from '../artwork/store.js';
import type { AppDeps, Routes } from './context.js';

/** The pictures that Mediarr keeps itself (#644). */
export function setupArtwork(routes: Routes, deps: AppDeps): void {
  routes.signedIn(
    '/artwork',
    artworkRoutes({
      store: createArtworkStore(deps.db),
      cache: createArtworkCache(deps.config.artworkDir),
      onLost: deps.startArtwork,
    }),
  );
}
