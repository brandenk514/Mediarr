import { Router, type RequestHandler } from 'express';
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
import { MediaRequestError, type MediaRequestService } from './service.js';

const ID = z.object({ id: z.string().uuid() });

/** Asking for a movie or series that is not in the library (#343). */
export function mediaRequestRoutes(service: MediaRequestService): Router {
  const router = Router();

  /** Checks the input, answers with the result, and turns known errors into codes. */
  function route<Input>(
    schema: z.ZodType<Input>,
    from: 'body' | 'params' | 'query',
    answer: (input: Input, session: SessionData) => Promise<unknown>,
    status = 200,
  ): RequestHandler {
    return async (req, res, next) => {
      try {
        const { session } = req;
        if (session === undefined) {
          res.status(401).json({ error: 'unauthenticated' });
          return;
        }
        // eslint-disable-next-line security/detect-object-injection -- one of three fixed names
        const input = schema.safeParse(req[from]);
        if (!input.success) {
          res.status(400).json({ error: 'invalid_request' });
          return;
        }
        const body = await answer(input.data, session);
        if (body === undefined) res.status(204).end();
        else res.status(status).json(body);
      } catch (error) {
        if (error instanceof MediaRequestError) {
          res.status(error.status).json({ error: error.code });
        } else next(error);
      }
    };
  }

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
