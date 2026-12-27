import type { RequestHandler } from 'express';
import { readListQuery } from '@mediarr/module-api';
import type { SearchService } from './service.js';

/**
 * GET /api/v1/search?q= (#588). Like Home, it answers for several modules at
 * once, so the per-user module access of #557 has to be applied in the
 * service, next to the hidden modules.
 */
export function searchRoute(service: SearchService): RequestHandler {
  return async (req, res, next) => {
    try {
      const query = readListQuery(req, res);
      if (query === null) return;
      res.json(
        query.q === undefined
          ? { results: [], truncated: false }
          : await service.search(query.q),
      );
    } catch (error) {
      next(error);
    }
  };
}
