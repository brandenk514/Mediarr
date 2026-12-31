import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { API_PREFIX } from '@mediarr/shared';
import { originGuard } from './lib/csrf.js';
import { createRequestLogging } from './lib/request-logging.js';
import { healthRoutes } from './routes/health.js';
import { SERVER_VERSION } from './version.js';
import type { AppDeps } from './setup/context.js';
import { createAddRequest } from './setup/add-request.js';
import { setupAudiobooks } from './setup/audiobooks.js';
import { setupAuth } from './setup/auth.js';
import { setupBackups } from './setup/backups.js';
import { setupBooks } from './setup/books.js';
import { setupCalendar } from './setup/calendar.js';
import { setupDiscover } from './setup/discover.js';
import { setupDownloads } from './setup/downloads.js';
import { setupErrors } from './setup/errors.js';
import { setupHome } from './setup/home.js';
import { setupIndexers } from './setup/indexers.js';
import { setupLibraryScans } from './setup/library-scans.js';
import { setupLibrarySource } from './setup/library-source.js';
import { setupMcp } from './setup/mcp.js';
import { setupArtwork } from './setup/artwork.js';
import { setupMediaServers } from './setup/media-servers.js';
import { setupModules } from './setup/modules.js';
import { setupMovies } from './setup/movies.js';
import { setupMusic } from './setup/music.js';
import { setupPlayback } from './setup/playback.js';
import { setupProgress } from './setup/progress.js';
import { setupReading } from './setup/reading.js';
import { setupRequests } from './setup/requests.js';
import { setupRootFolders } from './setup/root-folders.js';
import { setupSearch } from './setup/search.js';
import { setupStats } from './setup/stats.js';
import { setupTv } from './setup/tv.js';
import { setupUnmatchedFiles } from './setup/unmatched-files.js';
import { setupWanted } from './setup/wanted.js';
import { setupWatchlist } from './setup/watchlist.js';

export type { AppDeps } from './setup/context.js';

/**
 * Assembles the app. The order matters: what a request passes on its way to
 * a route is what is mounted above it here.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  // Each proxy in front appends the address it saw to X-Forwarded-For, so
  // req.ip (which login throttling keys on) is the client's only when this
  // matches the real number of proxies. The bundled nginx alone is 1.
  app.set('trust proxy', deps.config.trustProxyHops);
  app.use(helmet());
  // Mounted before anything that can reject a request: a body express.json
  // refuses or an origin the guard blocks skips every later middleware, so
  // logging mounted after them would leave those requests without a trace.
  app.use(createRequestLogging(deps.logger));
  // The API-traffic aggregates (#266) count the same traffic the access log
  // writes — for the admin system stats. Health stays out, the same as the
  // access log; the counting rides the response, so it sees final statuses.
  app.use(deps.apiTraffic.middleware);
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use(originGuard());

  app.use(
    `${API_PREFIX}/health`,
    healthRoutes({
      db: deps.db,
      redis: deps.redis,
      version: SERVER_VERSION,
      startedAt: deps.startedAt,
    }),
  );

  // From here on every route needs a session: `routes` is the only way to
  // mount one, and it comes from the auth setup.
  const routes = setupAuth(app, deps);
  setupBackups(routes, deps);
  const addRequest = createAddRequest(deps);
  setupMcp(routes, deps, addRequest);
  setupRequests(routes, deps, addRequest);
  setupWatchlist(routes, deps);
  setupDiscover(routes, deps);
  setupArtwork(routes, deps);
  setupMediaServers(routes, deps);
  setupLibrarySource(routes, deps);
  setupIndexers(routes, deps);
  setupDownloads(routes, deps);
  setupRootFolders(routes, deps);
  setupLibraryScans(routes, deps);
  setupUnmatchedFiles(routes, deps, addRequest);
  setupPlayback(routes, deps);
  setupProgress(routes, deps);
  setupReading(routes, deps);
  setupTv(routes, deps);
  setupMovies(routes, deps);
  setupMusic(routes, deps);
  setupBooks(routes, deps);
  setupAudiobooks(routes, deps);
  setupWanted(routes, deps);
  setupModules(routes, deps);
  setupStats(routes, deps);
  setupHome(routes, deps);
  setupSearch(routes, deps);
  setupCalendar(routes, deps);

  setupErrors(app, deps.logger);
  return app;
}
