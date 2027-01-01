import type { Express } from 'express';
import { API_PREFIX } from '@mediarr/shared';
import { authRoutes } from '../auth/routes.js';
import { requireAuth } from '../auth/middleware.js';
import { createUnfinishedSignOuts } from '../auth/unfinished-sign-outs.js';
import { createLoginThrottle, createRedisLoginThrottleStore } from '../lib/login-throttle.js';
import { createUserStore } from '../users/store.js';
import { createUserService } from '../users/service.js';
import { userRoutes } from '../users/routes.js';
import { createApiTokenStore } from '../api-tokens/store.js';
import { createApiTokenService } from '../api-tokens/service.js';
import { apiTokenRoutes } from '../api-tokens/routes.js';
import { createRoutes, type AppDeps, type Routes } from './context.js';

/**
 * Signing in, API tokens and user accounts. Returns the mounts for every
 * route that needs a session, so nothing can be mounted behind one before
 * this has run.
 */
export function setupAuth(app: Express, deps: AppDeps): Routes {
  // Login throttling: Redis-backed per-IP and per-username counters with an
  // escalating username lockout (issue #15), applied before the auth router
  // so every login attempt is counted. The middleware itself skips anything
  // but POST; app.use matches at least every path spelling the router's
  // POST /login does (trailing slash, casing), so none gets around it.
  const loginThrottle = createLoginThrottle({
    store: createRedisLoginThrottleStore(deps.redis),
    options: {
      windowSeconds: deps.config.loginRateLimitWindowSeconds,
      maxAttempts: deps.config.loginRateLimitMax,
      lockoutBaseSeconds: deps.config.loginLockoutBaseSeconds,
      lockoutMaxSeconds: deps.config.loginLockoutMaxSeconds,
    },
    logger: deps.logger,
  });
  // The hand-rolled LoginThrottleStore middleware IS the rate limiter for
  // logins; CodeQL's missing-rate-limiting query only recognizes library
  // limiters, so this mount is excluded via the codeql comment below.
  // codeql[js/missing-rate-limiting]
  app.use(`${API_PREFIX}/auth/login`, loginThrottle.middleware);
  const userStore = createUserStore(deps.db);
  const signOuts = createUnfinishedSignOuts(deps.db, deps.logger);
  const userService = createUserService({
    userStore,
    sessionStore: deps.store,
    signOuts,
    logger: deps.logger,
  });
  app.use(
    `${API_PREFIX}/auth`,
    authRoutes({
      db: deps.db,
      store: deps.store,
      signOuts,
      config: deps.config,
      logger: deps.logger,
      // A successful login clears the username counters and takes its own
      // attempt back off the IP counter; failures from that IP stay counted.
      onLoginSuccess: (who) => loginThrottle.recordSuccess(who),
      users: userService,
      throttle: loginThrottle,
    }),
  );
  // API tokens (issue #215): bearer credentials for agents and programmatic
  // access. The resolver feeds requireAuth's bearer fallback, so a token
  // works on every authenticated route; the MCP endpoint (M16) reuses the
  // same chain instead of growing a parallel auth path.
  const apiTokenService = createApiTokenService({
    tokenStore: createApiTokenStore(deps.db),
    userStore,
    sessionStore: deps.store,
  });
  const routes = createRoutes(app, requireAuth(deps.store, apiTokenService.resolveSession));
  // Mounted after the general /auth router, which answers none of these
  // paths and falls through; every route here requires a session (cookie or
  // bearer).
  routes.signedIn('/auth/tokens', apiTokenRoutes({ service: apiTokenService }));
  // User management (issue #16): admin-only. Change-own-password lives under
  // /auth because it is available to every signed-in user.
  routes.admin(
    '/users',
    userRoutes({
      service: userService,
      throttle: loginThrottle,
      logger: deps.logger,
    }),
  );
  return routes;
}
