import {
  createTvAddStore,
  createTvCalendarStore,
  createTvRefreshStore,
  createTvSeriesStore,
} from '@mediarr/module-tv';
import {
  createMovieAddStore,
  createMovieImportStore,
  createMovieLibraryStore,
  createMovieRefreshStore,
} from '@mediarr/module-movies';
import {
  createMusicAddStore,
  createMusicImportStore,
  createMusicLibraryStore,
} from '@mediarr/module-music';
import { createBooksAddStore, createBooksLibraryStore } from '@mediarr/module-books';
import { createBookManagementService } from '../books-management/service.js';
import { createBooksManagementStore } from '../books-management/store.js';
import { createMovieManagementService } from '../movie-management/service.js';
import { createMovieManagementStore } from '../movie-management/store.js';
import { createMusicManagementService } from '../music-management/service.js';
import { createMusicManagementStore } from '../music-management/store.js';
import {
  BOOKS_MODULE,
  MOVIES_MODULE,
  MUSIC_MODULE,
  TV_MODULE,
} from '../quality-profiles/modules.js';
import { createQualityProfileService } from '../quality-profiles/service.js';
import { createQualityProfileStore } from '../quality-profiles/store.js';
import { createRegradeTrigger } from '../regrade/routes.js';
import { createTvSeriesService } from '../tv-series/service.js';
import { createTvSeriesAdminStore } from '../tv-series/store.js';
import { mcpAuthContext } from '../mcp/auth.js';
import { mcpRoutes } from '../mcp/routes.js';
import { createMcpServer } from '../mcp/server.js';
import { createDbLibrarySearch } from '../mcp/library-search.js';
import { createAddRequestService } from '../mcp/add-request.js';
import { createMcpManageService } from '../mcp/manage.js';
import type { McpToolDeps } from '../mcp/tools.js';
import type { AppDeps, Routes } from './context.js';

/** The MCP endpoint for agents. */
export function setupMcp(routes: Routes, deps: AppDeps): void {
  // MCP endpoint (issues #216/#217/#218/#220): stateless Streamable HTTP
  // for agents. It reuses the exact bearer chain above — a token that works
  // on REST works here — and the global express.json() has already parsed
  // POST bodies, which the SDK transport consumes through its documented
  // pre-parsed-body path, so no raw-body middleware is needed on this
  // mount. The read tools (slice C) consume the deps bundle below: module
  // stores over the db, the process's shared metadata clients, and the
  // indexer fan-out the module context already carries. The add tools
  // (slice D) go through the add-request service, built over the same
  // providers plus the write and refresh surfaces. The manage tools (slice
  // E) go through the manage service below, built over the REST surface's
  // own services and trigger factories. Built once; the endpoint's
  // per-request servers register the same stateless tools against them.
  // The manage service (slice E, #220) over the REST surface's own
  // services: the four management services behind set_monitored, the four
  // per-module quality-profile services behind assign_quality_profile and
  // list_quality_profiles — each wired with the module's regrade trigger,
  // exactly as the REST setup files wire them, so an assignment sweeps the
  // library like the REST path does — and the trigger factories behind the
  // three trigger tools, over the same enqueueJob the REST mounts use.
  const mcpManageService = createMcpManageService({
    tvSeries: createTvSeriesService({ store: createTvSeriesAdminStore(deps.db) }),
    movies: createMovieManagementService({ store: createMovieManagementStore(deps.db) }),
    music: createMusicManagementService({ store: createMusicManagementStore(deps.db) }),
    books: createBookManagementService({ store: createBooksManagementStore(deps.db) }),
    qualityProfiles: {
      tv: createQualityProfileService({
        store: createQualityProfileStore(deps.db, 'tv'),
        definition: TV_MODULE,
        triggerRegrade: createRegradeTrigger('tv', deps.enqueueJob),
      }),
      movies: createQualityProfileService({
        store: createQualityProfileStore(deps.db, 'movies'),
        definition: MOVIES_MODULE,
        triggerRegrade: createRegradeTrigger('movies', deps.enqueueJob),
      }),
      music: createQualityProfileService({
        store: createQualityProfileStore(deps.db, 'music'),
        definition: MUSIC_MODULE,
        triggerRegrade: createRegradeTrigger('music', deps.enqueueJob),
      }),
      books: createQualityProfileService({
        store: createQualityProfileStore(deps.db, 'books'),
        definition: BOOKS_MODULE,
        triggerRegrade: createRegradeTrigger('books', deps.enqueueJob),
      }),
    },
    enqueueJob: deps.enqueueJob,
    // TV and movies share the one TMDB key; without it the refresh tools
    // answer provider_not_configured, like the REST routes' 503.
    metadataRefreshConfigured: Boolean(deps.config.tmdbApiKey),
  });

  // The library read surfaces back both the tools' get_item and the add
  // tools' detail answers — one instance each, shared.
  const mcpSeriesStore = createTvSeriesStore(deps.db);
  const mcpMovieStore = createMovieLibraryStore(deps.db);
  const mcpMusicStore = createMusicLibraryStore(deps.db);
  const mcpBooksStore = createBooksLibraryStore(deps.db);
  const mcpToolDeps: McpToolDeps = {
    librarySearch: createDbLibrarySearch(deps.db),
    tvSeriesStore: mcpSeriesStore,
    tvCalendarStore: createTvCalendarStore(deps.db),
    movieLibraryStore: mcpMovieStore,
    musicLibraryStore: mcpMusicStore,
    booksLibraryStore: mcpBooksStore,
    ...deps.metadataProviders,
    indexerSearch: deps.moduleCtx.indexerSearch,
    addRequest: createAddRequestService({
      tvMetadataProvider: deps.metadataProviders.tvMetadataProvider,
      movieMetadataProvider: deps.metadataProviders.movieMetadataProvider,
      tvAddStore: createTvAddStore(deps.db),
      tvRefreshStore: createTvRefreshStore(deps.db),
      movieAddStore: createMovieAddStore(deps.db),
      movieImportStore: createMovieImportStore(deps.db),
      movieRefreshStore: createMovieRefreshStore(deps.db),
      tvSeriesStore: mcpSeriesStore,
      movieLibraryStore: mcpMovieStore,
      musicMetadataProvider: deps.metadataProviders.musicMetadataProvider,
      booksMetadataProvider: deps.metadataProviders.booksMetadataProvider,
      musicAddStore: createMusicAddStore(deps.db),
      musicImportStore: createMusicImportStore(deps.db),
      booksAddStore: createBooksAddStore(deps.db),
      musicLibraryStore: mcpMusicStore,
      booksLibraryStore: mcpBooksStore,
      logger: deps.logger,
    }),
    manage: mcpManageService,
    logger: deps.logger,
  };
  routes.signedIn(
    '/mcp',
    mcpAuthContext(),
    mcpRoutes({ createServer: () => createMcpServer(mcpToolDeps) }),
  );
}
