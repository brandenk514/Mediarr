import { Router } from 'express';
import { z } from 'zod';
import {
  CREATE_MEDIA_REQUEST,
  CREATE_MEDIA_REQUEST_RESPONSE,
  MEDIA_REQUEST_DTO,
  MEDIA_REQUEST_LIST_DTO,
  MEDIA_REQUEST_LIST_QUERY,
  type MediaRequestDto,
} from '@mediarr/shared';
import { requireAdmin } from '../auth/middleware.js';
import type { SessionData } from '../auth/sessions.js';
import { sessionRoute as route } from '../lib/session-route.js';
import type { MediaRequestService } from './service.js';

const ID = z.object({ id: z.string().uuid() });

/** Asking for a movie or series that is not in the library (#343). */
export function mediaRequestRoutes(service: MediaRequestService): Router {
  const router = Router();

  router.get(
    '/',
    route(MEDIA_REQUEST_LIST_QUERY, 'query', async (query, session) =>
      MEDIA_REQUEST_LIST_DTO.parse(await service.list(query, session)),
    ),
  );
  router.post(
    '/',
    route(
      CREATE_MEDIA_REQUEST,
      'body',
      async (request, session) =>
        CREATE_MEDIA_REQUEST_RESPONSE.parse(await service.create(request, session)),
      201,
    ),
  );
  router.delete(
    '/:id',
    route(ID, 'params', ({ id }, session) => service.cancel(id, session)),
  );

  const change = (work: (id: string, session: SessionData) => Promise<MediaRequestDto>) =>
    route(ID, 'params', async ({ id }, session) => MEDIA_REQUEST_DTO.parse(await work(id, session)));
  router.post('/:id/approve', requireAdmin, change(service.approve));
  router.post('/:id/decline', requireAdmin, change(service.decline));
  router.post('/:id/undo', requireAdmin, change(service.undo));
  return router;
}
