import { Router } from 'express';
import { z } from 'zod';
import {
  LIST_QUERY,
  WATCHLIST_ADD_RESPONSE,
  WATCHLIST_DTO,
  WATCHLIST_IDS_DTO,
  WATCHLIST_REMOVE_RESPONSE,
  WATCHLIST_TITLE,
} from '@mediarr/shared';
import { sessionRoute as route } from '../lib/session-route.js';
import type { WatchlistService } from './service.js';

const TITLE = z.object({
  module: WATCHLIST_TITLE.shape.module,
  tmdbId: z.string().regex(/^\d{1,10}$/).transform(Number).pipe(WATCHLIST_TITLE.shape.tmdbId),
});
const UNDO = z.object({ undoId: z.string().uuid() });

/**
 * What the signed-in user wants to remember (#533). Every route is about their
 * own list; there is none for that of others, not for admins either.
 */
export function watchlistRoutes(service: WatchlistService): Router {
  const router = Router();
  router.get(
    '/',
    route(LIST_QUERY, 'query', async (query, session) =>
      WATCHLIST_DTO.parse(await service.list(query, session)),
    ),
  );
  router.get(
    '/ids',
    route(z.unknown(), 'query', async (_query, session) =>
      WATCHLIST_IDS_DTO.parse(await service.ids(session)),
    ),
  );
  router.post(
    '/undo/:undoId',
    route(UNDO, 'params', ({ undoId }, session) => service.undoRemove(undoId, session)),
  );
  router.put(
    '/:module/:tmdbId',
    route(TITLE, 'params', async (title, session) =>
      WATCHLIST_ADD_RESPONSE.parse(await service.add(title, session)),
    ),
  );
  router.delete(
    '/:module/:tmdbId',
    route(TITLE, 'params', async (title, session) =>
      WATCHLIST_REMOVE_RESPONSE.parse(await service.remove(title, session)),
    ),
  );
  return router;
}
