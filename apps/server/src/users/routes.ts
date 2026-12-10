import { Router, type NextFunction, type Response } from 'express';
import { CHANGE_ROLE_REQUEST, CREATE_USER_REQUEST, SESSION_COOKIE } from '@mediarr/shared';
import {
  readAuthEpoch,
  restampSession,
  type SessionStore,
} from '../auth/sessions.js';
import { UserError, type UserService } from './service.js';

export interface UserRouteDeps {
  service: UserService;
  /** Needed to re-stamp the acting admin's own session after a self role change. */
  sessionStore: SessionStore;
}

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
      const parsed = CHANGE_ROLE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const updated = await deps.service.changeRole(req.params.id, parsed.data);
      // The epoch bump invalidated the acting admin's own session when they
      // changed their own role; re-stamp it so they stay signed in.
      const session = req.session;
      if (session && session.userId === req.params.id) {
        // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
        const token = req.cookies?.[SESSION_COOKIE];
        if (typeof token === 'string' && token.length > 0) {
          const epoch = await readAuthEpoch(deps.sessionStore, session.userId);
          await restampSession(deps.sessionStore, token, { ...session, role: parsed.data.role }, epoch);
        }
      }
      res.json(updated);
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      await deps.service.remove(req.params.id, req.session?.userId ?? '');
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