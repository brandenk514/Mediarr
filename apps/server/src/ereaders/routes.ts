import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  BOOK_SEND_REQUEST,
  BOOK_SENDING_DTO,
  EREADER_REQUEST,
  ereaderProblem,
  isKindleAddress,
  SHARED_EREADER_REQUEST,
} from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { EmailService } from '../email/service.js';
import type { ModuleAccess } from '../playback/service.js';
import type { EreaderStore } from './store.js';

const ID = z.string().uuid().toLowerCase();

export interface EreaderRouteDeps {
  store: EreaderStore;
  email: Pick<EmailService, 'settings'>;
  mayOpenModule: ModuleAccess;
  /** Starts the job for a send that is stored. */
  enqueue(sendId: string): Promise<void>;
  /** Whether that job is still waiting or running. */
  isQueued(sendId: string): Promise<boolean>;
}

type Handler = (req: Request, res: Response) => Promise<void>;

const handle =
  (handler: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}

/** The e-readers of the signed-in user (issue #442). No route takes a user's id. */
export function ereaderRoutes({ store, email }: Pick<EreaderRouteDeps, 'store' | 'email'>): Router {
  const router = Router();

  router.get(
    '/',
    handle(async (req, res) => {
      const user = signedIn(req, res);
      if (user === null) return;
      const [settings, ereaders] = await Promise.all([email.settings(), store.own(user.userId)]);
      res.json({ sender: settings?.sender ?? null, ereaders });
    }),
  );

  router.post(
    '/',
    handle(async (req, res) => {
      const user = signedIn(req, res);
      if (user === null) return;
      const parsed = EREADER_REQUEST.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid_request');
      const added = await store.addOwn(user.userId, parsed.data);
      if (added === null) return fail(res, 409, 'ereader_limit_reached');
      res.status(201).json(added);
    }),
  );

  router.put(
    '/:id',
    handle(async (req, res) => {
      const user = signedIn(req, res);
      if (user === null) return;
      const id = ID.safeParse(req.params.id);
      const parsed = EREADER_REQUEST.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid_request');
      const saved = id.success ? await store.editOwn(user.userId, id.data, parsed.data) : null;
      if (saved === null) return fail(res, 404, 'not_found');
      res.json(saved);
    }),
  );

  router.delete(
    '/:id',
    handle(async (req, res) => {
      const user = signedIn(req, res);
      if (user === null) return;
      const id = ID.safeParse(req.params.id);
      if (!id.success || !(await store.removeOwn(user.userId, id.data))) {
        return fail(res, 404, 'not_found');
      }
      res.status(204).end();
    }),
  );

  return router;
}

/** The e-readers that admins share with others. For admins. */
export function sharedEreaderRoutes(store: EreaderStore): Router {
  const router = Router();

  router.get(
    '/',
    handle(async (_req, res) => {
      res.json(await store.shared());
    }),
  );

  router.post(
    '/',
    handle(async (req, res) => {
      const parsed = SHARED_EREADER_REQUEST.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid_request');
      res.status(201).json(await store.addShared(parsed.data));
    }),
  );

  router.put(
    '/:id',
    handle(async (req, res) => {
      const id = ID.safeParse(req.params.id);
      const parsed = SHARED_EREADER_REQUEST.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid_request');
      const saved = id.success ? await store.editShared(id.data, parsed.data) : null;
      if (saved === null) return fail(res, 404, 'not_found');
      res.json(saved);
    }),
  );

  router.delete(
    '/:id',
    handle(async (req, res) => {
      const id = ID.safeParse(req.params.id);
      if (!id.success || !(await store.removeShared(id.data))) return fail(res, 404, 'not_found');
      res.status(204).end();
    }),
  );

  return router;
}

/** What can be sent of a book, and sending it. Takes ids only, never an address or a path. */
export function bookSendingRoutes({
  store,
  email,
  mayOpenModule,
  enqueue,
  isQueued,
}: EreaderRouteDeps): Router {
  const router = Router();

  router.get(
    '/:bookId',
    handle(async (req, res) => {
      const user = signedIn(req, res);
      if (user === null) return;
      const id = ID.safeParse(req.params.bookId);
      const editions =
        id.success && (await mayOpenModule(user, 'books')) ? await store.editions(id.data) : null;
      if (editions === null) return fail(res, 404, 'not_found');
      const [settings, ereaders, sends] = await Promise.all([
        email.settings(),
        store.usable(user.userId),
        store.sends(user.userId, id.data!, isQueued),
      ]);
      res.json(
        BOOK_SENDING_DTO.parse({
          sender: settings?.sender ?? null,
          maxAttachmentMb: settings?.maxAttachmentMb ?? 0,
          ereaders: ereaders.map(({ id, name, address, shared }) => ({
            ...{ id, name, shared },
            isKindle: isKindleAddress(address),
          })),
          editions,
          sends,
        }),
      );
    }),
  );

  router.post(
    '/',
    handle(async (req, res) => {
      const user = signedIn(req, res);
      if (user === null) return;
      const parsed = BOOK_SEND_REQUEST.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid_request');
      const { editionId, ereaderId } = parsed.data;
      const edition = (await mayOpenModule(user, 'books')) ? await store.edition(editionId) : null;
      if (edition === null) return fail(res, 404, 'file_gone');
      const ereader = (await store.usable(user.userId)).find(({ id }) => id === ereaderId);
      if (ereader === undefined) return fail(res, 404, 'ereader_gone');
      const settings = await email.settings();
      if (settings === null) return fail(res, 409, 'not_configured');
      const problem = ereaderProblem(
        edition,
        { isKindle: isKindleAddress(ereader.address) },
        settings.maxAttachmentMb,
      );
      if (problem !== null) return fail(res, 409, problem);
      const send = await store.addSend({ userId: user.userId, ereader, edition });
      if (send === null) return fail(res, 429, 'send_limit_reached');
      try {
        await enqueue(send.id);
      } catch (error) {
        await store.finish(send.id, 'failed');
        throw error;
      }
      res.status(202).json({ id: send.id });
    }),
  );

  return router;
}

function signedIn(req: Request, res: Response): SessionData | null {
  if (req.session === undefined) {
    fail(res, 401, 'unauthenticated');
    return null;
  }
  return req.session;
}
