import {
  createLibraryStatusStore,
  createWorkCatalogs,
  createWorkStatusStore,
} from '@mediarr/module-discover';
import { createKeyedQueue } from '../lib/keyed-queue.js';
import type { AddRequestService } from '../mcp/add-request.js';
import { createModuleVisibilityStore } from '../modules/visibility.js';
import { mediaRequestRoutes } from '../requests/routes.js';
import { createMediaRequestService } from '../requests/service.js';
import { createMediaRequestStore } from '../requests/store.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleAccess } from './module-access.js';

/** Asking for movies and series (#343), albums and books (#616): any signed-in user asks, admins decide. */
export function setupRequests(routes: Routes, deps: AppDeps, addRequest: AddRequestService): void {
  const { movieMetadataProvider, tvMetadataProvider, musicMetadataProvider, booksMetadataProvider } =
    deps.metadataProviders;
  routes.signedIn(
    '/requests',
    mediaRequestRoutes(
      createMediaRequestService({
        store: createMediaRequestStore(deps.db),
        library: createLibraryStatusStore(deps.db),
        works: createWorkCatalogs({ music: musicMetadataProvider, books: booksMetadataProvider }),
        workLibrary: createWorkStatusStore(deps.db),
        addRequest,
        movieMetadataProvider,
        tvMetadataProvider,
        visibility: createModuleVisibilityStore(deps.db),
        mayOpenModule: createModuleAccess(deps),
        queue: createKeyedQueue(),
      }),
    ),
  );
}
