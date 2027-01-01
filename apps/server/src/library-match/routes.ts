import { Router } from 'express';
import { z } from 'zod';
import { LIBRARY_MATCH_CHECK, LIBRARY_MATCH_DTO, LIBRARY_MATCH_REQUEST } from '@mediarr/shared';
import { sessionRoute } from '../lib/session-route.js';
import type { LibraryMatchService } from './service.js';

const NOTHING = z.unknown();

/** Matching an older library to the media folders (issue #648): admins only. */
export function libraryMatchRoutes(service: LibraryMatchService): Router {
  const router = Router();
  router.get(
    '/',
    sessionRoute(NOTHING, 'query', async () => LIBRARY_MATCH_DTO.parse(await service.get())),
  );
  router.get(
    '/check',
    sessionRoute(NOTHING, 'query', async () => LIBRARY_MATCH_CHECK.parse(await service.check())),
  );
  router.post(
    '/',
    sessionRoute(LIBRARY_MATCH_REQUEST, 'body', async (options) =>
      LIBRARY_MATCH_DTO.parse(await service.match(options)),
    ),
  );
  router.post(
    '/start-searches',
    sessionRoute(NOTHING, 'query', async () =>
      LIBRARY_MATCH_DTO.parse(await service.startSearches()),
    ),
  );
  return router;
}
