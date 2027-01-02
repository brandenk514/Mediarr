import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  LISTENING_BOOKMARK_DTO,
  LISTENING_BOOKMARK_EDIT_REQUEST,
  LISTENING_BOOKMARK_REQUEST,
  LISTENING_BOOKMARKS_DTO,
  LISTENING_SESSIONS_DTO,
  LISTENING_SESSIONS_QUERY,
  LISTENING_TITLE_TYPE,
  PROGRESS_CONTINUE_DTO,
  PROGRESS_LOOKUP_DTO,
  PROGRESS_LOOKUP_QUERY,
  PROGRESS_NOT_INTERESTED_REQUEST,
  PROGRESS_PLAYED_REQUEST,
  PROGRESS_REPORT_REQUEST,
  PROGRESS_REPORT_RESPONSE_DTO,
  PROGRESS_RESET_REQUEST,
  PROGRESS_SERIES_DTO,
  PROGRESS_TITLE_DTO,
  PROGRESS_TITLE_ID,
  PROGRESS_TITLE_TYPE,
  PROGRESS_UNDO_DTO,
} from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { ProgressError, type ProgressService } from './service.js';

const ID = z.object({ id: PROGRESS_TITLE_ID });
const TITLE = ID.extend({ type: PROGRESS_TITLE_TYPE });
const LISTENING_TITLE = ID.extend({ type: LISTENING_TITLE_TYPE });
const BOOKMARK_EDIT = LISTENING_BOOKMARK_EDIT_REQUEST.extend(ID.shape);
const UNDO = z.object({ undoId: z.string().uuid() });
const CONTINUE_QUERY = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });

/**
 * What the signed-in user watched and read (#607). Every route is about their
 * own progress; there is none for that of others, not for admins either.
 */
export function progressRoutes(service: ProgressService): Router {
  const router = Router();

  /** Checks the input, answers with the result, and turns known errors into codes. */
  function route<Input>(
    schema: z.ZodType<Input>,
    from: 'body' | 'params' | 'query' | ((req: Request) => unknown),
    answer: (input: Input, session: SessionData) => Promise<unknown>,
  ): RequestHandler {
    return async (req, res, next) => {
      try {
        const { session } = req;
        if (session === undefined) {
          res.status(401).json({ error: 'unauthenticated' });
          return;
        }
        // eslint-disable-next-line security/detect-object-injection -- one of three fixed names
        const input = schema.safeParse(typeof from === 'function' ? from(req) : req[from]);
        if (!input.success) {
          res.status(400).json({ error: 'invalid_request' });
          return;
        }
        const body = await answer(input.data, session);
        if (body === undefined) res.status(204).end();
        else res.json(body);
      } catch (error) {
        if (error instanceof ProgressError) res.status(error.status).json({ error: error.code });
        else next(error);
      }
    };
  }

  router.post(
    '/',
    route(PROGRESS_REPORT_REQUEST, 'body', async (request, session) =>
      PROGRESS_REPORT_RESPONSE_DTO.parse(await service.report(request, session)),
    ),
  );
  router.post(
    '/played',
    route(PROGRESS_PLAYED_REQUEST, 'body', async (request, session) =>
      PROGRESS_UNDO_DTO.parse(await service.setPlayed(request, session)),
    ),
  );
  router.post(
    '/reset',
    route(PROGRESS_RESET_REQUEST, 'body', async (request, session) =>
      PROGRESS_UNDO_DTO.parse(await service.reset(request, session)),
    ),
  );
  router.post(
    '/not-interested',
    route(PROGRESS_NOT_INTERESTED_REQUEST, 'body', async (request, session) =>
      PROGRESS_UNDO_DTO.parse(await service.setNotInterested(request, session)),
    ),
  );
  router.post(
    '/undo/:undoId',
    route(UNDO, 'params', ({ undoId }, session) => service.undo(undoId, session)),
  );
  router.get(
    '/continue',
    route(CONTINUE_QUERY, 'query', async ({ limit }, session) =>
      PROGRESS_CONTINUE_DTO.parse(await service.toContinue(limit, session)),
    ),
  );
  router.get(
    '/lookup',
    route(PROGRESS_LOOKUP_QUERY, 'query', async ({ titles }, session) =>
      PROGRESS_LOOKUP_DTO.parse(await service.lookUp(titles, session)),
    ),
  );
  router.post(
    '/bookmarks',
    route(LISTENING_BOOKMARK_REQUEST, 'body', async (request, session) =>
      LISTENING_BOOKMARK_DTO.parse(await service.addBookmark(request, session)),
    ),
  );
  router.patch(
    '/bookmarks/:id',
    route(
      BOOKMARK_EDIT,
      (req) => ({ ...(req.body as object), id: req.params.id }),
      async ({ id, note }, session) =>
        LISTENING_BOOKMARK_DTO.parse(await service.editBookmark(id, note, session)),
    ),
  );
  router.delete(
    '/bookmarks/:id',
    route(ID, 'params', ({ id }, session) => service.deleteBookmark(id, session)),
  );
  router.get(
    '/sessions',
    route(LISTENING_SESSIONS_QUERY, 'query', async (query, session) =>
      LISTENING_SESSIONS_DTO.parse(await service.sessions(query, session)),
    ),
  );
  router.delete(
    '/sessions/:id',
    route(ID, 'params', ({ id }, session) => service.deleteSession(id, session)),
  );
  router.get(
    '/series/:id',
    route(ID, 'params', async ({ id }, session) =>
      PROGRESS_SERIES_DTO.parse(await service.series(id, session)),
    ),
  );
  router.get(
    '/:type/:id',
    route(TITLE, 'params', async ({ type, id }, session) =>
      PROGRESS_TITLE_DTO.parse(await service.title(type, id, session)),
    ),
  );
  router.get(
    '/:type/:id/bookmarks',
    route(LISTENING_TITLE, 'params', async ({ type, id }, session) =>
      LISTENING_BOOKMARKS_DTO.parse(await service.bookmarks(type, id, session)),
    ),
  );
  return router;
}
