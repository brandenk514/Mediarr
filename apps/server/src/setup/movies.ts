import { createRegradeTrigger, regradeRoutes } from '../regrade/routes.js';
import { movieGrabRoutes } from '../grabs/routes.js';
import { createMoviesImportTrigger, moviesImportRoutes } from '../movies-import/routes.js';
import {
  createMoviesMetadataRefreshTrigger,
  moviesMetadataRefreshRoutes,
} from '../movies-refresh/routes.js';
import { createMovieCollectionAdminStore } from '../movies-collections/store.js';
import { moviesCollectionRoutes } from '../movies-collections/routes.js';
import { createMovieManagementStore } from '../movie-management/store.js';
import { createMovieManagementService } from '../movie-management/service.js';
import { movieManagementRoutes } from '../movie-management/routes.js';
import { createMovieNamingStore } from '../movie-naming/store.js';
import { createMovieNamingService } from '../movie-naming/service.js';
import { movieNamingRoutes } from '../movie-naming/routes.js';
import { createMovieSettingsStore } from '../movie-settings/store.js';
import { movieSettingsRoutes } from '../movie-settings/routes.js';
import { createQualityProfileModule } from '../quality-profiles/module.js';
import { MOVIES_MODULE } from '../quality-profiles/modules.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleGrabs } from './downloads.js';

/** The admin side of the movies module; the reads are on its own router. */
export function setupMovies(routes: Routes, deps: AppDeps): void {
  // Movie library import (issue #144): a whole-library operation like the
  // TV import — admin-only with the same 202 + job-id trigger shape and
  // fixed dedupe id.
  routes.admin(
    '/movies',
    moviesImportRoutes({ triggerImport: createMoviesImportTrigger(deps.enqueueJob) }),
  );
  // Movie metadata refresh (issue #36): same 202 + job-id trigger shape as
  // the TV refresh (#103), admin-only. Without a TMDB API key the endpoint
  // answers 503 instead of queueing a no-op.
  routes.admin(
    '/movies',
    moviesMetadataRefreshRoutes({
      triggerRefresh: createMoviesMetadataRefreshTrigger(deps.enqueueJob),
      providerConfigured: Boolean(deps.config.tmdbApiKey),
    }),
  );
  // Collection monitored toggle (issue #36): admin-only like the rest of the
  // movie config surface; the user-scoped collection read lives on the
  // module router (GET /api/v1/modules/movies/collections).
  routes.admin(
    '/movies',
    moviesCollectionRoutes({ store: createMovieCollectionAdminStore(deps.db) }),
  );
  // Movie quality profiles (issue #205; management was #37): one shared
  // factory serves every module — admin-only, the seeded default ("Any")
  // is protected from deletion; movie assignment lives under /movies with
  // the other movie config.
  const movieQualityProfiles = createQualityProfileModule(MOVIES_MODULE, {
    db: deps.db,
    // Profile edits, removals and movie reassignments sweep the library
    // (#37); same fixed dedupe id as the manual trigger.
    triggerRegrade: createRegradeTrigger('movies', deps.enqueueJob),
  });
  routes.admin('/movies/quality-profiles', movieQualityProfiles.managementRoutes);
  routes.admin('/movies', movieQualityProfiles.assignmentRoutes);
  // Movie-library management (issue #38): the monitored toggle and the
  // manual identify flow — admin-only like the rest of the /movies config
  // surface; the user-scoped reads live on the module router
  // (GET /api/v1/modules/movies/library). Movies are flat: re-identifying a
  // matched movie replaces the match directly (no replace flag, contrast
  // the TV flow #123/#131). The new match's year and release dates are
  // stored with it (#519); the rest arrives on the next metadata refresh.
  routes.admin(
    '/movies',
    movieManagementRoutes({
      service: createMovieManagementService({
        store: createMovieManagementStore(deps.db),
        metadataProvider: deps.metadataProviders.movieMetadataProvider,
        settings: createMovieSettingsStore(deps.db),
      }),
    }),
  );
  // Movie grabs (#145): the manual half of the movie acquisition chain —
  // the mirror of the TV mount (#29): admin-only, and the wanted-movie
  // sweep (#145) runs the same parameterized grab service worker-side.
  const grabMovieStore = createMovieManagementStore(deps.db);
  routes.admin(
    '/movies/grabs',
    movieGrabRoutes({
      service: createModuleGrabs(
        deps,
        'movies',
        async (id) => (await grabMovieStore.getMovie(id)) !== null,
      ),
    }),
  );
  // Movie re-grade (issue #37): re-parses stored movie qualities across
  // the library. Admin-only with the same 202 + job-id trigger shape;
  // profile edits enqueue the same job best-effort (see the
  // quality-profiles service).
  routes.admin(
    '/movies',
    regradeRoutes({ triggerRegrade: createRegradeTrigger('movies', deps.enqueueJob) }),
  );
  // Movie naming (issue #37): settings-level movie configuration and its
  // preview — admin-only like the rest of the /movies config surface.
  // Preview renders only; actual file renaming executes in M10.
  routes.admin(
    '/movies/naming',
    movieNamingRoutes({
      service: createMovieNamingService({ store: createMovieNamingStore(deps.db) }),
    }),
  );
  // Movie-module settings (#519): the release-date country the metadata
  // refresh stores — admin-only like the rest of the /movies config
  // surface; #522 reuses the key when it adds the Settings-area controls.
  routes.admin('/movies', movieSettingsRoutes({ store: createMovieSettingsStore(deps.db) }));
}
