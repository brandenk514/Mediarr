import { Router } from 'express';
import type { SystemStatsService } from './system.js';

/**
 * The system stats route (M19, issue #266): `GET /stats/system`, mounted
 * admin-only ahead of the signed-in `/stats` routes so `/stats/:module`
 * never answers for `system` — infrastructure details are admin
 * information, unlike the library stats. The route answers with every
 * collector's current reading; a collector that fails fails the answer
 * through the app's error handler, the same as every other route.
 */
export interface SystemStatsRouteDeps {
  service: SystemStatsService;
}

export function systemStatsRoutes(deps: SystemStatsRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await deps.service.stats());
    } catch (error) {
      next(error);
    }
  });

  return router;
}