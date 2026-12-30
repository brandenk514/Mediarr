import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { READING_BOOK_DTO, READING_PREFERENCES, type ReadingFormat } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { Logger } from '../lib/logger.js';
import {
  MediaFileError,
  mediaFileErrorBody,
  type MediaFileAccess,
  type OpenMediaFile,
} from '../media-files/access.js';
import { sendFile } from '../playback/send-file.js';
import type { ModuleAccess } from '../playback/service.js';
import type { ProgressStore } from '../progress/store.js';
import type { ReadingStore } from './store.js';

export interface ReadingRouteDeps {
  store: ReadingStore;
  progress: Pick<ProgressStore, 'title'>;
  access: Pick<MediaFileAccess, 'open'>;
  mayOpenModule: ModuleAccess;
  logger: Pick<Logger, 'warn'>;
}

const ID = z.string().uuid().toLowerCase();

const CONTENT_TYPE: Record<ReadingFormat, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
};

/**
 * Reading books (issue #440); for every signed-in user. No answer holds a path,
 * and no route takes one. Where the user is in a book is saved by `/progress`.
 */
export function readingRoutes(deps: ReadingRouteDeps): Router {
  const { store, progress, access, mayOpenModule, logger } = deps;
  const router = Router();

  router.get('/books/:id', async (req, res, next) => {
    try {
      const user = signedIn(req, res);
      if (user === null) return;
      const id = ID.safeParse(req.params.id);
      const book = id.success && (await mayOpenModule(user, 'books')) ? await store.book(id.data) : null;
      if (book === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const [reached, preferences] = await Promise.all([
        progress.title(user.userId, { type: 'book', id: id.data! }),
        store.preferences(user.userId),
      ]);
      const { place = null, fraction = null } = reached?.state ?? {};
      res.json(READING_BOOK_DTO.parse({ ...book, place, fraction, preferences }));
    } catch (error) {
      next(error);
    }
  });

  router.put('/preferences', async (req, res, next) => {
    try {
      const user = signedIn(req, res);
      if (user === null) return;
      const parsed = READING_PREFERENCES.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await store.savePreferences(user.userId, parsed.data);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.get('/editions/:id/file', async (req, res, next) => {
    const user = signedIn(req, res);
    if (user === null) return;
    const left = new AbortController();
    res.on('close', () => left.abort());
    let file: OpenMediaFile | null = null;
    try {
      const id = ID.safeParse(req.params.id);
      const found = id.success && (await mayOpenModule(user, 'books')) ? await store.file(id.data) : null;
      if (found === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      file = await access.open(found.storedPath);
      // A book is content from outside: opened by its address, it must not
      // become a page of this site.
      res.set('Content-Disposition', 'attachment');
      await sendFile(req, res, {
        file,
        contentType: CONTENT_TYPE[found.format],
        signal: left.signal,
        onRead: () => undefined,
      });
    } catch (error) {
      if (error instanceof MediaFileError) {
        logger.warn({ code: error.code }, 'A book cannot be read');
      }
      // Too late for an answer: the client left, or the file broke off.
      if (res.headersSent || res.destroyed) res.destroy();
      else respondError(req, res, next, error);
    } finally {
      // Waits for its turn, and for a drive that is offline, so not awaited.
      file?.close().catch(() => undefined);
    }
  });

  return router;
}

function signedIn(req: Request, res: Response): SessionData | null {
  if (req.session === undefined) {
    res.status(401).json({ error: 'unauthenticated' });
    return null;
  }
  return req.session;
}

function respondError(req: Request, res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MediaFileError) {
    res.removeHeader('Content-Disposition');
    res.status(503).json(mediaFileErrorBody(error, req.session?.role ?? 'user'));
  } else {
    next(error);
  }
}
