import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  WANTED_GET_ALL_REQUEST,
  WANTED_GET_ALL_RESPONSE,
  WANTED_GET_DTO,
  WANTED_GET_LIST_RESPONSE,
  WANTED_GET_REQUEST,
  WANTED_MODULE,
} from '@mediarr/shared';
import { WantedGetError, type WantedGets } from './get.js';

const MODULE = z.object({ module: WANTED_MODULE });
const TITLE = MODULE.extend({ id: z.string().uuid() });

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof WantedGetError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}

/** Get, Upgrade and Get all (#595), for admins. Mounted at /api/v1/wanted. */
export function wantedGetRoutes({ gets }: { gets: WantedGets }): Router {
  const router = Router();

  router.get('/:module/gets', async (req, res, next) => {
    try {
      const params = MODULE.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const items = await gets.list(params.data.module);
      res.json(WANTED_GET_LIST_RESPONSE.parse({ items }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/:module/gets', async (req, res, next) => {
    try {
      const params = MODULE.safeParse(req.params);
      const body = WANTED_GET_ALL_REQUEST.safeParse(req.body ?? {});
      if (
        !params.success ||
        !body.success ||
        // Ignored, it would ask for a whole library instead of one title.
        (body.data.seriesId !== undefined && params.data.module !== 'tv')
      ) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const queued = await gets.getAll(params.data.module, body.data);
      res.status(202).json(WANTED_GET_ALL_RESPONSE.parse({ queued }));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/:module/gets/:id', async (req, res, next) => {
    try {
      const params = TITLE.safeParse(req.params);
      const body = WANTED_GET_REQUEST.safeParse(req.body ?? {});
      if (!params.success || !body.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const { module, id } = params.data;
      res.status(202).json(WANTED_GET_DTO.parse(await gets.get(module, id, body.data.upgrade)));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}
