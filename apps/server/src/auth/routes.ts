import { Router, type NextFunction, type Response } from 'express';
import type { CookieOptions } from 'express';
import {
  CHANGE_PASSWORD_REQUEST,
  LOGIN_REQUEST,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
} from '@mediarr/shared';
import type { MediarrDb } from '@mediarr/db';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../lib/logger.js';
import { evenWithoutRedis } from '../lib/redis.js';
import {
  loginIdentity,
  confirmingUser,
  type LoginIdentity,
  type LoginThrottle,
} from '../lib/login-throttle.js';
import { UserError, type UserService } from '../users/service.js';
import type { SessionStore } from './sessions.js';
import { destroySession } from './sessions.js';
import { loginUser } from './service.js';
import { requireAuth } from './middleware.js';
import type { UnfinishedSignOuts } from './unfinished-sign-outs.js';

export interface AuthRouteDeps {
  db: MediarrDb;
  store: SessionStore;
  /** Keeps a sign-out that Redis did not answer, in case of a restart. */
  signOuts: Pick<UnfinishedSignOuts, 'addSession'>;
  config: ServerConfig;
  logger: Logger;
  /** Called after a successful login; settles the throttling counters. */
  onLoginSuccess?: (identity: LoginIdentity) => Promise<void>;
  /** Change-own-password (issue #16); not admin-only, so it lives here. */
  users: Pick<UserService, 'changeOwnPassword' | 'get'>;
  /** Limits guesses at the current password (issue #599). */
  throttle: Pick<LoginThrottle, 'allowConfirmation' | 'recordConfirmation'>;
}

function cookieOptions(config: ServerConfig): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    // Browsers drop a Secure cookie that arrives over plain HTTP.
    secure: config.nodeEnv === 'production' && !config.allowInsecureHttp,
    maxAge: SESSION_TTL_SECONDS * 1000,
    path: '/',
  };
}

export function authRoutes(deps: AuthRouteDeps): Router {
  const router = Router();

  // Login attempts are throttled by the custom middleware mounted in app.ts
  // before this router; CodeQL's missing-rate-limiting query only recognizes
  // library limiters, so the handler is excluded via the codeql comment.
  // codeql[js/missing-rate-limiting]
  router.post('/login', async (req, res, next) => {
    try {
      // Login throttling is applied by the per-IP and per-username counters
      // mounted in app.ts before this router.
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
        // Failed-attempt log (issue #15): username and address only, never
        // the password.
        deps.logger.warn(
          { ip: req.ip ?? 'unknown', username: parsed.data.username },
          'Failed login attempt',
        );
        res.status(401).json({ error: 'invalid_credentials' });
        return;
      }
      // Built with the same helper the throttle middleware counts with, so
      // the clear always targets the keys the attempt incremented (issue #290).
      await deps.onLoginSuccess?.(loginIdentity(req));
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
      // First, so that this browser is signed out whatever becomes of the rest.
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      if (typeof token === 'string' && token.length > 0) {
        await evenWithoutRedis(destroySession(deps.store, token), async () => {
          deps.logger.warn('Redis does not answer: a session ends once it is back');
          await deps.signOuts.addSession(token);
        });
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  // Read from the account, because the session's createdAt is when this
  // device signed in, not when the user joined (issue #599).
  router.get('/me', requireAuth(deps.store), async (req, res, next) => {
    try {
      const user = req.session ? await deps.users.get(req.session.userId) : null;
      if (!user) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      res.json({ user });
    } catch (error) {
      next(error);
    }
  });

  // Change own password (issue #16): verifies the current password, re-hashes
  // the new one, invalidates every other device and keeps this session.
  // Guesses at the current password are limited by the throttle below; CodeQL
  // only recognizes library limiters.
  // codeql[js/missing-rate-limiting]
  router.post('/password', requireAuth(deps.store), async (req, res, next) => {
    try {
      const parsed = CHANGE_PASSWORD_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const session = req.session;
      // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
      const token = req.cookies?.[SESSION_COOKIE];
      if (!session || typeof token !== 'string' || token.length === 0) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      const who = confirmingUser(req, session);
      if (!(await deps.throttle.allowConfirmation(who, res))) return;
      try {
        await deps.users.changeOwnPassword(session.userId, token, session, parsed.data);
      } catch (error) {
        if (error instanceof UserError && error.code === 'invalid_credentials') {
          deps.logger.warn(
            { ip: who.ip, username: who.username },
            'Wrong current password while changing a password',
          );
        }
        throw error;
      }
      // The password is changed, also when the counter can't be cleared now.
      await evenWithoutRedis(deps.throttle.recordConfirmation(who), () =>
        deps.logger.warn(
          { ip: who.ip, username: who.username },
          'Redis does not answer: a password confirmation stays counted',
        ),
      );
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof UserError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}