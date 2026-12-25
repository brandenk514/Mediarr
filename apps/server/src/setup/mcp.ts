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
import { mcpAuthContext } from '../mcp/auth.js';
import { mcpRoutes } from '../mcp/routes.js';
import { createMcpServer } from '../mcp/server.js';
import { createDbLibrarySearch } from '../mcp/library-search.js';
import { createAddRequestService } from '../mcp/add-request.js';
import type { McpToolDeps } from '../mcp/tools.js';
import type { AppDeps, Routes } from './context.js';

/** The MCP endpoint for agents. */
export function setupMcp(routes: Routes, deps: AppDeps): void {
  // MCP endpoint (issues #216/#217/#218): stateless Streamable HTTP for
  // agents. It reuses the exact bearer chain above — a token that works on
  // REST works here — and the global express.json() has already parsed POST
  // bodies, which the SDK transport consumes through its documented
  // pre-parsed-body path, so no raw-body middleware is needed on this
  // mount. The read tools (slice C) consume the deps bundle below: module
  // stores over the db, the process's shared metadata clients, and the
  // indexer fan-out the module context already carries. The add tools
  // (slice D) go through the add-request service, built over the same
  // providers plus the write and refresh surfaces. Built once; the
  // endpoint's per-request servers register the same stateless tools
  // against them.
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
    logger: deps.logger,
  };
  routes.signedIn(
    '/mcp',
    mcpAuthContext(),
    mcpRoutes({ createServer: () => createMcpServer(mcpToolDeps) }),
  );
}
