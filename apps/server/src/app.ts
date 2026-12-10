import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { API_PREFIX } from '@mediarr/shared';
import type { JobName } from '@mediarr/queue';
import type { Logger } from './lib/logger.js';
import { authRoutes } from './auth/routes.js';
import { requireAdmin, requireAuth } from './auth/middleware.js';
import { originGuard } from './lib/csrf.js';
import { createLoginRateLimiters } from './lib/rate-limit.js';
import { healthRoutes } from './routes/health.js';
import { createMediaServerStore } from './media-servers/store.js';
import { createMediaServerService } from './media-servers/service.js';
import { mediaServerRoutes } from './media-servers/routes.js';
import { createLibraryStore } from './libraries/store.js';
import { createLibraryService } from './libraries/service.js';
import { libraryRoutes } from './libraries/routes.js';
import { createRootFolderStore } from './root-folders/store.js';
import { createRootFolderService } from './root-folders/service.js';
import { rootFolderRoutes } from './root-folders/routes.js';
import type { ModuleRegistry } from './modules/registry.js';
import type { ModuleContext } from '@mediarr/module-api';
import type { ServerConfig } from './config.js';
import type { SessionStore } from './auth/sessions.js';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import { SERVER_VERSION } from './version.js';

export interface AppDeps {
  db: MediarrDb;
  redis: Redis;
  store: SessionStore;
  config: ServerConfig;
  logger: Logger;
  registry: ModuleRegistry;
  moduleCtx: ModuleContext;
  startedAt: number;
  /**
   * Enqueues a background job and returns the (possibly deduplicated) job
   * id. Distinct from moduleCtx.enqueueJob because sync triggers pass BullMQ
   * opts (jobId dedupe, removal policies) that the module contract lacks.
   */
  enqueueJob(
    jobName: JobName,
    data: unknown,
    opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
  ): Promise<string>;
}

export function createApp(deps: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  // One trusted proxy (nginx) in front; it appends the real client IP to
  // X-Forwarded-For, which req.ip then reports for rate limiting.
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use(originGuard());
  app.use(pinoHttp({ logger: deps.logger, autoLogging: { ignore: (req) => req.url === `${API_PREFIX}/health` } }));

  app.use(
    `${API_PREFIX}/health`,
    healthRoutes({
      db: deps.db,
      redis: deps.redis,
      version: SERVER_VERSION,
      startedAt: deps.startedAt,
    }),
  );
  // Login throttling: per client IP and per targeted username, applied before
  // the auth router so every login attempt is counted.
  const loginLimiters = createLoginRateLimiters(deps.config);
  app.use(`${API_PREFIX}/auth/login`, loginLimiters.perIp, loginLimiters.perUsername);
  app.use(
    `${API_PREFIX}/auth`,
    authRoutes({ db: deps.db, store: deps.store, config: deps.config }),
  );
  const requireAuthMiddleware = requireAuth(deps.store);
  app.get(`${API_PREFIX}/modules`, requireAuthMiddleware, (_req, res) => {
    res.json(deps.registry.list());
  });
  // Media-server management is admin-only: credentials and library topology
  // are infrastructure configuration, not user content.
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
  app.use(
    `${API_PREFIX}/media-servers`,
    requireAuthMiddleware,
    requireAdmin,
    mediaServerRoutes({ service: mediaServerService, sync: libraryService }),
  );
  // Library listing and sync triggers are infrastructure configuration too.
  app.use(
    `${API_PREFIX}/libraries`,
    requireAuthMiddleware,
    requireAdmin,
    libraryRoutes({ service: libraryService }),
  );
  // Root folders say where each module's content lives (issue #22) — likewise
  // admin-only infrastructure configuration.
  app.use(
    `${API_PREFIX}/root-folders`,
    requireAuthMiddleware,
    requireAdmin,
    rootFolderRoutes({ service: createRootFolderService({ store: createRootFolderStore(deps.db) }) }),
  );
  for (const { id, router } of deps.registry.mounts(deps.moduleCtx)) {
    // Module data is user-scoped content; nothing under /modules is public.
    app.use(`${API_PREFIX}/modules/${id}`, requireAuthMiddleware, router);
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    deps.logger.error({ err: error }, 'Unhandled request error');
    if (res.headersSent) return;
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}