import type { RequestHandler } from 'express';
import type { HomeService } from './service.js';

/**
 * GET /api/v1/home (#587). It answers for several modules at once, so the
 * per-user module access of #557 has to be applied in the service, next to
 * the hidden modules: no module router stands in front of it.
 */
export function homeRoute(service: HomeService): RequestHandler {
  return async (req, res, next) => {
    try {
      const { session } = req;
      if (session === undefined) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      res.json(await service.home({ userId: session.userId, isAdmin: session.role === 'admin' }));
    } catch (error) {
      next(error);
    }
  };
}
