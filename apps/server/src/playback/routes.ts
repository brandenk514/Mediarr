import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { PLAYBACK_SESSION_DTO, PLAYBACK_START_REQUEST } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { Logger } from '../lib/logger.js';
import {
  MediaFileError,
  mediaFileErrorBody,
  type MediaFileAccess,
  type OpenMediaFile,
} from '../media-files/access.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import { sendFile } from './send-file.js';
import { PlaybackError, type ModuleAccess, type PlaybackService } from './service.js';
import type { PlaybackSessions, PlaybackStream } from './sessions.js';

/** How long a stream may go on after its user signed out or lost access. */
const RECHECK_MS = 5_000;
/** How long one check may take: without Redis it would wait, and the stream go on. */
const RECHECK_TIMEOUT_MS = 10_000;

export interface PlaybackRouteDeps {
  service: PlaybackService;
  sessions: PlaybackSessions;
  access: Pick<MediaFileAccess, 'open'>;
  mayOpenModule: ModuleAccess;
  logger: Pick<Logger, 'warn'>;
  recheckMs?: number;
  recheckTimeoutMs?: number;
}

const ID_SCHEMA = z.string().uuid();

/** Playing titles (issue #606); for every signed-in user. No answer holds a path. */
export function playbackRoutes(deps: PlaybackRouteDeps): Router {
  const { service, sessions, access, mayOpenModule, logger } = deps;
  const { recheckMs = RECHECK_MS, recheckTimeoutMs = RECHECK_TIMEOUT_MS } = deps;
  const router = Router();

  /** A request is checked once, but a stream can last for hours. */
  function watchAccess(req: Request, userId: string, stream: PlaybackStream): () => void {
    async function mayGoOn(): Promise<boolean> {
      const current = (await req.checkSession?.()) ?? null;
      return current?.userId === userId && (await mayOpenModule(current, stream.source.moduleId));
    }
    let checkingSince: number | null = null;
    const timer = setInterval(() => {
      if (checkingSince !== null) {
        if (performance.now() - checkingSince >= recheckTimeoutMs) stream.stop();
        return;
      }
      checkingSince = performance.now();
      mayGoOn()
        .catch(() => false)
        .then((allowed) => {
          checkingSince = null;
          if (!allowed) stream.stop();
        });
    }, recheckMs);
    return () => clearInterval(timer);
  }

  router.post('/sessions', async (req, res, next) => {
    try {
      const user = signedIn(req, res);
      if (user === null) return;
      const parsed = PLAYBACK_START_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      // Parsing keeps what the DTO does not name out of the answer.
      const started = PLAYBACK_SESSION_DTO.parse(await service.start(parsed.data, user));
      res.status(201).json(started);
    } catch (error) {
      respondError(req, res, next, error);
    }
  });

  router.post('/sessions/:id/keep-alive', (req, res) => {
    const user = signedIn(req, res);
    if (user === null) return;
    const id = ID_SCHEMA.safeParse(req.params.id);
    if (!id.success || !sessions.keepAlive(id.data, user.userId)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.status(204).end();
  });

  router.delete('/sessions/:id', (req, res) => {
    const user = signedIn(req, res);
    if (user === null) return;
    const id = ID_SCHEMA.safeParse(req.params.id);
    if (!id.success || !sessions.end(id.data, user.userId)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.status(204).end();
  });

  router.get('/sessions/:id/stream', async (req, res, next) => {
    const user = signedIn(req, res);
    if (user === null) return;
    const id = ID_SCHEMA.safeParse(req.params.id);
    const stream = id.success ? sessions.openStream(id.data, user.userId) : null;
    if (stream === null) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { source, signal } = stream;
    const stopWatching = watchAccess(req, user.userId, stream);
    let file: OpenMediaFile | null = null;
    try {
      if (!(await mayOpenModule(user, source.moduleId))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      file = await access.open(source.path);
      signal.throwIfAborted();
      if (
        file.size !== source.size ||
        file.modifiedAt.getTime() !== source.modifiedAt.getTime()
      ) {
        // The player knows the length and tracks of the version before.
        res.status(409).json({ error: 'file_changed' });
        return;
      }
      await sendFile(req, res, {
        file,
        contentType: source.contentType,
        signal,
        onRead: stream.active,
      });
    } catch (error) {
      if (error instanceof MediaFileError) {
        logger.warn({ code: error.code }, 'A stream stopped: the media file cannot be read');
      }
      // Too late for an answer: the client left, or it was stopped halfway.
      if (res.headersSent || res.destroyed) res.destroy();
      // Stopped before it began.
      else if (signal.aborted) res.status(404).json({ error: 'not_found' });
      else respondError(req, res, next, error);
    } finally {
      stopWatching();
      stream.close();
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
  if (error instanceof PlaybackError) {
    res.status(error.status).json({ error: error.code });
  } else if (error instanceof MediaFileError) {
    res.status(503).json(mediaFileErrorBody(error, req.session?.role ?? 'user'));
  } else if (error instanceof ToolMissingError) {
    res.status(503).json({ error: error.code });
  } else {
    next(error);
  }
}
