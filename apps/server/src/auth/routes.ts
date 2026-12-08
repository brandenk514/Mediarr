import { Router } from 'express';
import type { CookieOptions } from 'express';
import { LOGIN_REQUEST, SESSION_COOKIE, SESSION_TTL_SECONDS } from '@mediarr/shared';
import type { MediarrDb } from '@mediarr/db';
import type { ServerConfig } from '../config.js';
import type { SessionStore } from './sessions.js';
import { destroySession } from './sessions.js';
import { loginUser } from './service.js';
import { requireAuth } from './middleware.js';
import { checkRateLimit, type RateLimitStore } from '../lib/rate-limit.js';

export interface AuthRouteDeps {
  db: MediarrDb;
  store: SessionStore;
  rateLimitStore: RateLimitStore;
  config: ServerConfig;
}

function cookieOptions(config: ServerConfig): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.nodeEnv === 'production',
    maxAge: SESSION_TTL_SECONDS * 1000,
    path: '/',
  };
}

export function authRoutes(deps: AuthRouteDeps): Router {
  const router = Router();

  router.post('/login', async (req, res, next) => {
    try {
      // Throttle per client IP and per targeted username: the IP window stops
      // flooding, the username window stops distributed guessing against one
      // account. Both are counted even while blocked, so attempts can't reset
      // the window.
      const targetUsername =
        typeof (req.body as { username?: unknown } | undefined)?.username === 'string'
          ? ((req.body as { username: string }).username.slice(0, 64)).toLowerCase()
          : 'unknown';
      const allowed = await checkRateLimit(
        deps.rateLimitStore,
        [`rl:login:ip:${req.ip}`, `rl:login:user:${targetUsername}`],
        {
          max: deps.config.loginRateLimitMax,
          windowSeconds: deps.config.loginRateLimitWindowSeconds,
        },
      );
      if (!allowed) {
        res.status(429).json({ error: 'rate_limited' });
        return;
      }

      const parsed = LOGIN_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const result = await loginUser(
        deps.db,
        deps.store,
        parsed.data.username,
        parsed.data.password,
      );
      if (!result) {
        res.status(401).json({ error: 'invalid_credentials' });
        return;
      }
      res.cookie(SESSION_COOKIE, result.token, cookieOptions(deps.config));
      res.json({ user: result.user });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
      const token = req.cookies?.[SESSION_COOKIE];
      if (typeof token === 'string' && token.length > 0) {
        await destroySession(deps.store, token);
      }
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.get('/me', requireAuth(deps.store), (req, res) => {
    const session = req.session;
    if (!session) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    res.json({
      user: {
        id: session.userId,
        username: session.username,
        role: session.role,
        createdAt: session.createdAt,
      },
    });
  });

  return router;
}