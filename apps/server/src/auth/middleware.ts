import type { RequestHandler } from 'express';
import { SESSION_COOKIE } from '@mediarr/shared';
import type { SessionStore, SessionData } from './sessions.js';
import { readAuthEpoch, readSession } from './sessions.js';

declare module 'express-serve-static-core' {
  interface Request {
    session?: SessionData;
  }
}

export const requireAuth: (store: SessionStore) => RequestHandler =
  (store) =>
  async (req, res, next) => {
    // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
    const token = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string' || token.length === 0) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    const session = await readSession(store, token);
    if (!session) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    // Sessions minted before an epoch bump (password change, role change,
    // user delete) are stale and must not pass (issue #16).
    const currentEpoch = await readAuthEpoch(store, session.userId);
    if (session.epoch !== currentEpoch) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    req.session = session;
    next();
  };

/**
 * Admin-only gate. Must run after requireAuth so req.session is populated.
 */
export const requireAdmin: RequestHandler = (req, res, next) => {
  if (req.session?.role !== 'admin') {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  next();
};