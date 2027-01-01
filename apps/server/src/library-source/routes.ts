import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  LIBRARY_SOURCE_DTO,
  LIBRARY_SWITCH_CHECK,
  LIBRARY_SWITCH_REQUEST,
} from '@mediarr/shared';
import { sessionRoute } from '../lib/session-route.js';
import type { LibrarySourceService } from './service.js';
import type { LibrarySourceStore } from './settings.js';

const NOTHING = z.unknown();

/** Where the library comes from, and the switch to the media folders (issue #646): admins only. */
export function librarySourceRoutes(service: LibrarySourceService): Router {
  const router = Router();
  router.get(
    '/',
    sessionRoute(NOTHING, 'query', async () => LIBRARY_SOURCE_DTO.parse(await service.get())),
  );
  router.get(
    '/check',
    sessionRoute(NOTHING, 'query', async () => LIBRARY_SWITCH_CHECK.parse(await service.check())),
  );
  router.post(
    '/switch',
    sessionRoute(LIBRARY_SWITCH_REQUEST, 'body', async (options) =>
      LIBRARY_SOURCE_DTO.parse(await service.switchToFolders(options)),
    ),
  );
  router.post(
    '/switch-back',
    sessionRoute(NOTHING, 'query', async () =>
      LIBRARY_SOURCE_DTO.parse(await service.switchBack()),
    ),
  );
  router.post(
    '/resume-searches',
    sessionRoute(NOTHING, 'query', async () =>
      LIBRARY_SOURCE_DTO.parse(await service.resumeSearches()),
    ),
  );
  return router;
}

/**
 * Once the library comes from the media folders, a media server can be looked
 * at but not added, changed, removed or synced: switching back needs it as it was.
 */
export function onlyWithMediaServer(store: Pick<LibrarySourceStore, 'get'>): RequestHandler {
  return async (req, res, next) => {
    try {
      if (req.method !== 'GET' && (await store.get()).source !== 'media_server') {
        res.status(409).json({ error: 'media_server_not_used' });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
