import { Router, type NextFunction, type Response } from 'express';
import { EMAIL_SETTINGS_REQUEST } from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import type { EmailService } from './service.js';

/** The mail server (issue #442), for admins. The password never comes back. */
export function emailRoutes(service: EmailService): Router {
  const router = Router();

  router.get('/settings', async (_req, res, next) => {
    try {
      res.json({ settings: await service.settings() });
    } catch (error) {
      next(error);
    }
  });

  router.put('/settings', async (req, res, next) => {
    try {
      const parsed = EMAIL_SETTINGS_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json({ settings: await service.save(parsed.data) });
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/settings', async (_req, res, next) => {
    try {
      await service.remove();
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.post('/test', async (req, res, next) => {
    try {
      const parsed = EMAIL_SETTINGS_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await service.test(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof CodedError) res.status(error.status).json({ error: error.code });
  else next(error);
}
