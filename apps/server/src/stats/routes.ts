import { Router } from 'express';
import { StatsError, type StatsService } from './service.js';

export interface StatsRouteDeps {
  service: StatsService;
}

/**
 * Statistics API (M18, issues #261/#262): the overview and the per-module
 * stat sets behind requireAuth like every other signed-in read — library
 * statistics are user content, not configuration. The libraries section
 * inside the overview is the exception: library topology is admin-only
 * information, so the route passes the caller's role and the service empties
 * the list for everyone else (#628 review). The fixed path registers first
 * so the parameterized mounts that follow it — /stats/:module (#262) and
 * the admin-only /stats/system (#266) — never shadow it.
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

  router.get('/:module', async (req, res, next) => {
    try {
      res.json(await deps.service.moduleStats(req.params.module));
    } catch (error) {
      if (error instanceof StatsError) {
        // The registry's 404 semantics (#262): an id the registry does not
        // know — or one without a stat set yet — answers the same
        // not_found an unmatched module route does. Hidden modules still
        // answer: the overview is hiding's one exception (#510).
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  });

  return router;
}