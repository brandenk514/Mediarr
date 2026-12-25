import { createTvCalendarStore, createTvSeriesStore } from '@mediarr/module-tv';
import { createMovieLibraryStore } from '@mediarr/module-movies';
import { createMusicLibraryStore } from '@mediarr/module-music';
import { createBooksLibraryStore } from '@mediarr/module-books';
import { mcpAuthContext } from '../mcp/auth.js';
import { mcpRoutes } from '../mcp/routes.js';
import { createMcpServer } from '../mcp/server.js';
import { createDbLibrarySearch } from '../mcp/library-search.js';
import type { McpToolDeps } from '../mcp/tools.js';
import type { AppDeps, Routes } from './context.js';

/** The MCP endpoint for agents. */
export function setupMcp(routes: Routes, deps: AppDeps): void {
  // MCP endpoint (issues #216/#217): stateless Streamable HTTP for agents.
  // It reuses the exact bearer chain above — a token that works on REST
  // works here — and the global express.json() has already parsed POST
  // bodies, which the SDK transport consumes through its documented
  // pre-parsed-body path, so no raw-body middleware is needed on this
  // mount. The read tools (slice C) consume the deps bundle below: module
  // stores over the db, the process's shared metadata clients, and the
  // indexer fan-out the module context already carries. Built once; the
  // endpoint's per-request servers register the same stateless tools
  // against them.
  const mcpToolDeps: McpToolDeps = {
    librarySearch: createDbLibrarySearch(deps.db),
    tvSeriesStore: createTvSeriesStore(deps.db),
    tvCalendarStore: createTvCalendarStore(deps.db),
    movieLibraryStore: createMovieLibraryStore(deps.db),
    musicLibraryStore: createMusicLibraryStore(deps.db),
    booksLibraryStore: createBooksLibraryStore(deps.db),
    ...deps.metadataProviders,
    indexerSearch: deps.moduleCtx.indexerSearch,
    logger: deps.logger,
  };
  routes.signedIn(
    '/mcp',
    mcpAuthContext(),
    mcpRoutes({ createServer: () => createMcpServer(mcpToolDeps) }),
  );
}
