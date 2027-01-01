import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  PLAYBACK_CUES_DTO,
  PLAYBACK_CUES_QUERY,
  PLAYBACK_NEXT_EPISODE_DTO,
  PLAYBACK_PREFERENCES,
  PLAYBACK_SESSION_DTO,
  PLAYBACK_START_REQUEST,
} from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { Logger } from '../lib/logger.js';
import {
  MediaFileError,
  mediaFileErrorBody,
  type MediaFileAccess,
  type OpenMediaFile,
} from '../media-files/access.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import { ConversionError, type ConversionFile } from './conversions.js';
import type { PlaybackPreferencesStore } from './preferences.js';
import { sendFile } from './send-file.js';
import {
  HLS_PLAYLIST,
  HLS_TYPE,
  PlaybackError,
  type ModuleAccess,
  type PlaybackService,
} from './service.js';
import type { PlaybackSessions, PlaybackStream } from './sessions.js';
import { SubtitleError, type SubtitleReader } from './subtitles.js';

/** How long a stream may go on after its user signed out or lost access. */
const RECHECK_MS = 5_000;
/** How long a stream goes on without an answer: a restart of Redis should not end it. */
const RECHECK_TIMEOUT_MS = 10_000;

export interface PlaybackRouteDeps {
  service: PlaybackService;
  sessions: PlaybackSessions;
  access: Pick<MediaFileAccess, 'open'>;
  subtitles: SubtitleReader;
  preferences: Pick<PlaybackPreferencesStore, 'update'>;
  mayOpenModule: ModuleAccess;
  logger: Pick<Logger, 'warn'>;
  recheckMs?: number;
  recheckTimeoutMs?: number;
}

const ID_SCHEMA = z.string().uuid();

/** Playing titles (issue #606); for every signed-in user. No answer holds a path. */
export function playbackRoutes(deps: PlaybackRouteDeps): Router {
  const { service, sessions, access, subtitles, preferences, mayOpenModule, logger } = deps;
  const { recheckMs = RECHECK_MS, recheckTimeoutMs = RECHECK_TIMEOUT_MS } = deps;
  const router = Router();

  /** A request is checked once, but a stream can last for hours. */
  function watchAccess(req: Request, userId: string, stream: PlaybackStream): () => void {
    async function mayGoOn(): Promise<boolean> {
      const current = (await req.checkSession?.()) ?? null;
      return current?.userId === userId && (await mayOpenModule(current, stream.source.moduleId));
    }
    let isChecking = false;
    let waitingSince: number | null = null;
    function stopIfTimeIsUp(): void {
      if (waitingSince !== null && performance.now() - waitingSince >= recheckTimeoutMs) {
        stream.stop();
      }
    }
    const timer = setInterval(() => {
      if (isChecking) {
        stopIfTimeIsUp();
        return;
      }
      isChecking = true;
      waitingSince ??= performance.now();
      mayGoOn()
        .then((allowed) => {
          waitingSince = null;
          if (!allowed) stream.stop();
        })
        // No answer: the next round asks again. Once the time is up it does so
        // one last time, because Redis may be back since the round before.
        .catch(stopIfTimeIsUp)
        .finally(() => {
          isChecking = false;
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
      // Nobody is left to end it, and a conversion would go on for minutes.
      if (res.destroyed) sessions.end(started.id, user.userId);
      else res.status(201).json(started);
    } catch (error) {
      respondError(req, res, next, error);
    }
  });

  router.get('/episodes/:id/next', async (req, res, next) => {
    try {
      const user = signedIn(req, res);
      if (user === null) return;
      const id = ID_SCHEMA.safeParse(req.params.id);
      if (!id.success) throw new PlaybackError(404, 'not_found');
      res.json(PLAYBACK_NEXT_EPISODE_DTO.parse(await service.nextEpisode(id.data, user)));
    } catch (error) {
      respondError(req, res, next, error);
    }
  });

  router.put('/preferences', async (req, res, next) => {
    try {
      const user = signedIn(req, res);
      if (user === null) return;
      const parsed = PLAYBACK_PREFERENCES.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await preferences.update(user.userId, parsed.data);
      res.status(204).end();
    } catch (error) {
      next(error);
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

  /**
   * A stream in segments (issue #609). Each file is a request of its own, so
   * each one is checked, and nothing has to watch over it.
   */
  router.get('/sessions/:id/hls/:name', async (req, res, next) => {
    const user = signedIn(req, res);
    if (user === null) return;
    const id = ID_SCHEMA.safeParse(req.params.id);
    const found = id.success ? sessions.conversion(id.data, user.userId) : null;
    if (found === null) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { source, conversion } = found;
    let stream: PlaybackStream | null = null;
    let file: ConversionFile | null = null;
    try {
      if (!(await mayOpenModule(user, source.moduleId))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      if (req.params.name === HLS_PLAYLIST) {
        const left = new AbortController();
        res.on('close', () => left.abort());
        const playlist = await conversion.playlist(left.signal);
        if (left.signal.aborted) return;
        res.set({ 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' });
        if (playlist === null) res.status(503).json({ error: 'conversion_slow' });
        else res.type(HLS_TYPE).send(playlist);
        return;
      }
      // Holds an open file while the client takes its time, so it counts as a stream.
      stream = sessions.openStream(id.data!, user.userId);
      file = stream === null ? null : await conversion.open(req.params.name);
      if (stream === null || file === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      stream.signal.throwIfAborted();
      const { signal, active } = stream;
      await sendFile(req, res, { file, contentType: 'video/mp4', signal, onRead: active });
    } catch (error) {
      // Too late for an answer: the client left, or it was stopped halfway.
      if (res.headersSent || res.destroyed) res.destroy();
      else if (stream?.signal.aborted) res.status(404).json({ error: 'not_found' });
      else respondError(req, res, next, error);
    } finally {
      stream?.close();
      file?.close().catch(() => undefined);
    }
  });

  /** The text of subtitles, a piece at a time (issue #611). */
  router.get('/sessions/:id/subtitles/:subtitlesId', async (req, res, next) => {
    const user = signedIn(req, res);
    if (user === null) return;
    const query = PLAYBACK_CUES_QUERY.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const id = ID_SCHEMA.safeParse(req.params.id);
    // It holds an open file for as long as it reads, so it counts as a stream.
    const stream = id.success ? sessions.openStream(id.data, user.userId) : null;
    const source = stream?.source.subtitles.get(req.params.subtitlesId);
    if (stream === null || source === undefined) {
      stream?.close();
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.on('close', stream.stop);
    try {
      if (!(await mayOpenModule(user, stream.source.moduleId))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const { fromMs } = query.data;
      const answer = await subtitles.cues(stream.source, source, fromMs, stream.signal);
      stream.signal.throwIfAborted();
      res.set('Cache-Control', 'private, no-store').json(PLAYBACK_CUES_DTO.parse(answer));
    } catch (error) {
      if (res.destroyed) return;
      if (stream.signal.aborted) res.status(404).json({ error: 'not_found' });
      else respondError(req, res, next, error);
    } finally {
      stream.close();
    }
  });

  return router;
}

/** The disk that is full is the server's own, which `507` is made for. */
const CONVERSION_STATUS: Record<ConversionError['code'], number> = {
  conversion_busy: 503,
  conversion_failed: 409,
  conversion_folder: 503,
  disk_full: 507,
  file_changed: 409,
};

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
  } else if (error instanceof ConversionError) {
    res.status(CONVERSION_STATUS[error.code]).json({ error: error.code });
  } else if (error instanceof SubtitleError) {
    res.status(409).json({ error: error.code });
  } else if (error instanceof ToolMissingError) {
    res.status(503).json({ error: error.code });
  } else {
    next(error);
  }
}
