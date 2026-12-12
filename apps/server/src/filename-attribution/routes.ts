import { Router, type Request, type Response } from 'express';
import { TV_FILENAME_ATTRIBUTION_REQUEST } from '@mediarr/shared';
import type { FilenameAttributionStore } from './store.js';

export interface FilenameAttributionRouteDeps {
  store: FilenameAttributionStore;
}

/**
 * Filename→series attribution opt-in config (issue #98, sub-issue #119).
 * Mounted behind requireAuth + requireAdmin in app.ts under
 * /tv/filename-attribution — import-time configuration, admin-only like
 * the rest of the /tv config surface. The import worker reads the
 * setting when the job fires, so a change applies to the next import
 * without a restart.
 */
export function filenameAttributionRoutes(deps: FilenameAttributionRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response, next) => {
    try {
      res.json({ enabled: await deps.store.getEnabled() });
    } catch (error) {
      next(error);
    }
  });

  router.put('/', async (req: Request, res: Response, next) => {
    try {
      const parsed = TV_FILENAME_ATTRIBUTION_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await deps.store.setEnabled(parsed.data.enabled);
      res.json({ enabled: parsed.data.enabled });
    } catch (error) {
      next(error);
    }
  });

  return router;
}