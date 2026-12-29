import type { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { ManagementError } from './service.js';

// Ids are uuids; validating before the store keeps a malformed param from
// reaching Postgres as an invalid-uuid query error.
const ID_SCHEMA = z.string().uuid();

/**
 * Adds one "change this item" route: PUT <path>, where the path's only param
 * is the item's id. Answers what `change` returns; its ManagementErrors
 * become their static codes.
 */
export function putItem<Body>(
  router: Router,
  path: string,
  body: z.ZodType<Body>,
  change: (id: string, body: Body) => Promise<unknown>,
): void {
  router.put(path, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = ID_SCHEMA.safeParse(Object.values(req.params)[0]);
      const parsed = body.safeParse(req.body);
      if (!id.success || !parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await change(id.data, parsed.data));
    } catch (error) {
      if (error instanceof ManagementError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  });
}

/** Adds one "remove this item" route: DELETE <path>, with the item's id as the only param. */
export function deleteItem(
  router: Router,
  path: string,
  remove: (id: string) => Promise<void>,
): void {
  router.delete(path, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = ID_SCHEMA.safeParse(Object.values(req.params)[0]);
      if (!id.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await remove(id.data);
      res.status(204).end();
    } catch (error) {
      if (error instanceof ManagementError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  });
}
