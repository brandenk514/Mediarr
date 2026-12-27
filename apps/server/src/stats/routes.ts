import { Router } from 'express';
import type { StatsService } from './service.js';

export interface StatsRouteDeps {
  service: StatsService;
}

/**
 * Statistics API (M18, issue #261): the overview behind requireAuth like
 * every other signed-in read — library statistics are user content, not
 * configuration. The libraries section inside it is the exception: library
 * topology is admin-only information, so the route passes the caller's role
 * and the service empties the list for everyone else (#628 review). The
 * fixed path registers first so the parameterized mounts that follow it —
 * /stats/:module (#262) and the admin-only /stats/system (#266) — never
 * shadow it.
 */
export function statsRoutes(deps: StatsRouteDeps): Router {
  const router = Router();

  router.get('/overview', async (req, res, next) => {
    try {
      res.json(await deps.service.overview(req.session?.role === 'admin'));
    } catch (error) {
      next(error);
    }
  });

  return router;
}