import { Router } from 'express';
import { z } from 'zod';
import { StatsError, type StatsService } from './service.js';

export interface StatsRouteDeps {
  service: StatsService;
}

/**
 * The history look-back's ceiling (#263): ten years of days, leap years
 * included. The service turns `days` into a date by subtracting it from
 * today; past the Date range that arithmetic answers Invalid Time Value —
 * a 500 for any signed-in user — so the cap keeps every accepted value
 * inside it and the overflow answers the schema's 400 instead.
 */
const HISTORY_MAX_DAYS = 3660;

/**
 * The history query's wire shape (#263): an optional module id and an
 * optional positive-integer look-back in days, capped at HISTORY_MAX_DAYS.
 * Anything else answers the surface's 400 — whether the module id exists
 * is the service's registry check, not this schema's.
 */
const historyQuery = z.object({
  module: z.string().optional(),
  days: z.coerce.number().int().positive().max(HISTORY_MAX_DAYS).optional(),
});

/**
 * Statistics API (M18, issues #261/#262/#263): the overview, the rollup
 * history and the per-module stat sets behind requireAuth like every other
 * signed-in read — library statistics are user content, not configuration.
 * The libraries section inside the overview is the exception: library
 * topology is admin-only information, so the route passes the caller's role
 * and the service empties the list for everyone else (#628 review). The
 * fixed paths register first so the parameterized mounts that follow them —
 * /stats/:module (#262) and the admin-only /stats/system (#266) — never
 * shadow them; /stats/history (#263) would otherwise answer as the module
 * id "history".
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

  router.get('/history', async (req, res, next) => {
    try {
      const parsed = historyQuery.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.history(parsed.data));
    } catch (error) {
      if (error instanceof StatsError) {
        // The same registry 404 semantics as /stats/:module (#262).
        res.status(error.status).json({ error: error.code });
        return;
      }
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