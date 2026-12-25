import { Router, type NextFunction, type Response } from 'express';
import type { z } from 'zod';
import { NamingError, type NamingService } from './service.js';

/**
 * The naming config + preview API every module mounts under /<module>/naming,
 * behind requireAuth + requireAdmin in app.ts: both are settings-level, and
 * the preview reflects the stored format. No disk writes anywhere.
 */
export function namingRoutes<IdField extends string>(
  service: NamingService<IdField>,
  idField: IdField,
  schemas: {
    format: z.ZodType<{ format: string }>;
    preview: z.ZodType<Record<IdField, string> & { format?: string | undefined }>;
  },
): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await service.getFormat());
    } catch (error) {
      next(error);
    }
  });

  router.put('/', async (req, res, next) => {
    try {
      const parsed = schemas.format.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await service.setFormat(parsed.data.format));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/preview', async (req, res, next) => {
    try {
      const parsed = schemas.preview.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await service.preview(parsed.data[idField], parsed.data.format));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof NamingError) {
    res.status(error.status).json({
      error: error.code,
      ...(error.reason !== undefined ? { reason: error.reason } : {}),
      ...(error.unknownPlaceholders !== undefined
        ? { unknown: error.unknownPlaceholders }
        : {}),
    });
    return;
  }
  next(error);
}
