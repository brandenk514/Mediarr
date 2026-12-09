import { Router, type NextFunction, type Response } from 'express';
import { MEDIA_SERVER_REQUEST } from '@mediarr/shared';
import { MediaServerError, type MediaServerService } from './service.js';

export interface MediaServerRouteDeps {
  service: MediaServerService;
}

/**
 * Media-server management API. Mounted behind requireAuth + requireAdmin in
 * app.ts, so every route here is admin-only. Credentials never appear in
 * responses; test outcomes are returned as 200 results with static reason
 * codes, not as HTTP errors.
 */
export function mediaServerRoutes(deps: MediaServerRouteDeps): Router {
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
      const parsed = MEDIA_SERVER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(await deps.service.create(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Test a configuration without saving it.
  router.post('/test', async (req, res, next) => {
    try {
      const parsed = MEDIA_SERVER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.testRequest(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const parsed = MEDIA_SERVER_REQUEST.safeParse(req.body);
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

  router.post('/:id/test', async (req, res, next) => {
    try {
      res.json(await deps.service.test(req.params.id));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MediaServerError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}