import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  CHANGE_ROLE_REQUEST,
  CREATE_USER_REQUEST,
  SESSION_COOKIE,
  SET_USER_PASSWORD_REQUEST,
  type UserDto,
} from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import { confirmingUser, type LoginThrottle } from '../lib/login-throttle.js';
import { evenWithoutRedis } from '../lib/redis.js';
import { UserError, type UserService } from './service.js';

export interface UserRouteDeps {
  service: UserService;
  /** Limits guesses at the acting admin's password (issue #599). */
  throttle: Pick<LoginThrottle, 'allowConfirmation' | 'recordConfirmation' | 'clearUser'>;
  logger: Logger;
}

/**
 * User ids are DB-generated UUIDs — validating the path param before it
 * reaches the service keeps request data out of the guard logic (issue #53,
 * review finding D2), matching the module-router convention.
 */
const USER_PARAM = z.object({ id: z.string().uuid() });

/**
 * User-management API (issue #16). Mounted behind requireAuth + requireAdmin
 * in app.ts, so every route here is admin-only. The change-own-password
 * endpoint lives under /auth because it is not admin-only.
 */
export function userRoutes(deps: UserRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await deps.service.list());
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = CREATE_USER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(await deps.service.create(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:id/role', async (req, res, next) => {
    try {
      const params = USER_PARAM.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = CHANGE_ROLE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      // An admin who changes their own role stays signed in on this device.
      const { session } = req;
      // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
      const token: unknown = req.cookies?.[SESSION_COOKIE];
      const acting =
        session && typeof token === 'string' && token.length > 0 ? { token, session } : undefined;
      res.json(await deps.service.changeRole(params.data.id, parsed.data, acting));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // An admin sets someone else's password (issue #599). Attempts are limited
  // by the throttle below; CodeQL only recognizes library limiters.
  // codeql[js/missing-rate-limiting]
  router.put('/:id/password', async (req, res, next) => {
    try {
      const params = USER_PARAM.safeParse(req.params);
      const parsed = SET_USER_PASSWORD_REQUEST.safeParse(req.body);
      if (!params.success || !parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const session = req.session;
      if (!session) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      const who = confirmingUser(req, session);
      if (!(await deps.throttle.allowConfirmation(who, res))) return;
      const event = { ip: who.ip, username: who.username, targetUserId: params.data.id };
      let target: UserDto;
      try {
        target = await deps.service.setPassword(params.data.id, session.userId, parsed.data);
      } catch (error) {
        if (error instanceof UserError && error.code === 'invalid_credentials') {
          deps.logger.warn(event, 'Wrong password while setting another user’s password');
        }
        throw error;
      }
      // Only after the admin's password proved right: anything else has to
      // leave the attempt counted. Without Redis the counters run out by
      // themselves: the password is set all the same.
      await evenWithoutRedis(
        Promise.all([
          deps.throttle.recordConfirmation(who),
          // They may have locked themselves out guessing at the forgotten one.
          deps.throttle.clearUser(target),
        ]),
        () => deps.logger.warn(event, 'Redis does not answer: failed sign-ins stay counted'),
      );
      deps.logger.info(event, 'Admin set another user’s password');
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      const params = USER_PARAM.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await deps.service.remove(params.data.id, req.session?.userId ?? '');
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