import { createMediaServerStore } from '../media-servers/store.js';
import { createMediaServerService } from '../media-servers/service.js';
import { mediaServerRoutes } from '../media-servers/routes.js';
import {
  createMediaItemArtworkService,
  createMediaItemArtworkStore,
  mediaItemArtworkRoutes,
} from '../media-servers/artwork.js';
import { createLibraryStore } from '../libraries/store.js';
import { createLibraryService } from '../libraries/service.js';
import { libraryRoutes } from '../libraries/routes.js';
import { onlyWithMediaServer } from '../library-source/routes.js';
import type { AppDeps, Routes } from './context.js';

/** Media servers, their artwork, and the libraries synced from them. */
export function setupMediaServers(routes: Routes, deps: AppDeps): void {
  // The artwork proxy (issue #172) is the ONE user-scoped route on the
  // media-servers prefix — the music UI shows artist/album art to every
  // signed-in user. It must mount BEFORE the admin-only router below: its
  // single route answers, and every other path falls through to the admin
  // mount (which re-applies requireAuth + requireAdmin).
  routes.signedIn(
    '/media-servers',
    mediaItemArtworkRoutes({
      service: createMediaItemArtworkService({
        store: createMediaItemArtworkStore(deps.db),
        credentialKey: deps.config.credentialKey,
      }),
    }),
  );
  // Media-server management is admin-only: credentials and library topology
  // are infrastructure configuration, not user content.
  const isUsed = onlyWithMediaServer(deps.librarySourceStore);
  const mediaServerStore = createMediaServerStore(deps.db);
  const mediaServerService = createMediaServerService({
    store: mediaServerStore,
    credentialKey: deps.config.credentialKey,
  });
  const libraryService = createLibraryService({
    libraryStore: createLibraryStore(deps.db),
    mediaServerStore,
    enqueueJob: deps.enqueueJob,
  });
  routes.admin(
    '/media-servers',
    isUsed,
    mediaServerRoutes({ service: mediaServerService, sync: libraryService }),
  );
  // Library listing and sync triggers are infrastructure configuration too.
  routes.admin('/libraries', isUsed, libraryRoutes({ service: libraryService }));
}
