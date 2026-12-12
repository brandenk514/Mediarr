import { Router, type NextFunction, type Response } from 'express';
import { QUALITY_PROFILE_REQUEST, SERIES_PROFILE_REQUEST } from '@mediarr/shared';
import { QualityProfileError, type QualityProfileService } from './service.js';

export interface QualityProfileRouteDeps {
  service: QualityProfileService;
}

/**
 * Quality-profile management API (issue #109). Mounted behind requireAuth +
 * requireAdmin in app.ts, like the rest of media management configuration.
 * Name conflicts answer 409 with a static code; the request body shape is
 * validated against the shared schema before the service sees it.
 */
export function qualityProfileRoutes(deps: QualityProfileRouteDeps): Router {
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
      const parsed = QUALITY_PROFILE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(await deps.service.create(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const parsed = QUALITY_PROFILE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.update(req.params.id, parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      await deps.service.remove(req.params.id);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

/**
 * Series→profile assignment (issue #109). Lives under /tv alongside the
 * other TV configuration triggers; a null profileId resets the series to
 * the seeded default profile.
 */
export function seriesProfileRoutes(deps: QualityProfileRouteDeps): Router {
  const router = Router();

  router.put('/series/:seriesId/quality-profile', async (req, res, next) => {
    try {
      const parsed = SERIES_PROFILE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(
        await deps.service.assignSeriesProfile(req.params.seriesId, parsed.data.profileId),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof QualityProfileError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}