import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  BOOK_GRAB_DTO,
  BOOK_GRAB_LIST_RESPONSE,
  BOOK_GRAB_REQUEST,
  MOVIE_GRAB_DTO,
  MOVIE_GRAB_LIST_RESPONSE,
  MOVIE_GRAB_REQUEST,
  MUSIC_GRAB_DTO,
  MUSIC_GRAB_LIST_RESPONSE,
  MUSIC_GRAB_REQUEST,
  TV_GRAB_DTO,
  TV_GRAB_LIST_RESPONSE,
  TV_GRAB_REQUEST,
} from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import type { DownloadGrabRowWithClient } from './store.js';
import { GrabError, type GrabService } from './service.js';

/**
 * The grab API (#29 TV, #145 movies, #161 music, #176 books): the manual
 * half of the acquisition chain — grab a release from the module's release
 * search into a download client, and read the module's grab history.
 * Admin-only like the rest of the mutation surface (grabbing changes
 * library state); the user-facing search stays on the module router.
 * Mounted at /api/v1/tv/grabs, /api/v1/movies/grabs, /api/v1/music/grabs
 * and /api/v1/books/grabs in app.ts — one service, module-explicit routes.
 */

/**
 * The wire mapping — the same boundary-validation posture as the
 * download-import surface: rows stay loose (the reason column is text),
 * the DTO schemas enforce the static vocabularies on the way out. The
 * shared fields map once; each module adds its scope id.
 */
function grabDtoBase(row: DownloadGrabRowWithClient) {
  return {
    id: row.id,
    title: row.title,
    downloadUrl: row.downloadUrl,
    guid: row.guid,
    size: row.size,
    seeders: row.seeders,
    category: row.category,
    clientId: row.clientId,
    clientName: row.clientName,
    torrentId: row.torrentId,
    status: row.status,
    reason: row.reason,
    rootFolderId: row.rootFolderId,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface GrabRouteDeps {
  service: GrabService;
}

/** What one module's grab API does differently: its scope id and schemas. */
interface GrabApi {
  scope: 'seriesId' | 'movieId' | 'albumId' | 'bookId';
  request: z.ZodType<Parameters<GrabService['grab']>[0]>;
  grab: z.ZodType;
  list: z.ZodType;
  /** The scope's grab history, newest first. */
  listByScope(id: string): Promise<DownloadGrabRowWithClient[]>;
}

function grabRoutes(service: GrabService, api: GrabApi): Router {
  const router = Router();
  const listQuery = z.object({ [api.scope]: z.string().uuid() });
  // A module's grabs always carry its scope; the fallback only exists so the
  // row shape (nullable for other modules' scope columns) typechecks.
  const toDto = (row: DownloadGrabRowWithClient) => ({
    [api.scope]: row[api.scope] ?? '',
    ...grabDtoBase(row),
  });

  router.get('/', async (req, res, next) => {
    try {
      const parsed = listQuery.safeParse(req.query);
      const id = parsed.data?.[api.scope];
      if (id === undefined) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const grabs = await api.listByScope(id);
      res.json(api.list.parse({ grabs: grabs.map(toDto) }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = api.request.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(api.grab.parse(toDto(await service.grab(parsed.data))));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

export function tvGrabRoutes({ service }: GrabRouteDeps): Router {
  return grabRoutes(service, {
    scope: 'seriesId',
    request: TV_GRAB_REQUEST,
    grab: TV_GRAB_DTO,
    list: TV_GRAB_LIST_RESPONSE,
    listByScope: (id) => service.listBySeries(id),
  });
}

export function movieGrabRoutes({ service }: GrabRouteDeps): Router {
  return grabRoutes(service, {
    scope: 'movieId',
    request: MOVIE_GRAB_REQUEST,
    grab: MOVIE_GRAB_DTO,
    list: MOVIE_GRAB_LIST_RESPONSE,
    listByScope: (id) => service.listByMovie(id),
  });
}

export function musicGrabRoutes({ service }: GrabRouteDeps): Router {
  return grabRoutes(service, {
    scope: 'albumId',
    request: MUSIC_GRAB_REQUEST,
    grab: MUSIC_GRAB_DTO,
    list: MUSIC_GRAB_LIST_RESPONSE,
    listByScope: (id) => service.listByAlbum(id),
  });
}

export function bookGrabRoutes({ service }: GrabRouteDeps): Router {
  return grabRoutes(service, {
    scope: 'bookId',
    request: BOOK_GRAB_REQUEST,
    grab: BOOK_GRAB_DTO,
    list: BOOK_GRAB_LIST_RESPONSE,
    listByScope: (id) => service.listByBook(id),
  });
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  // DownloadClientError rides along: add-torrent failures (an unreachable
  // client, a deleted row) answer with the download-client service's own
  // static codes.
  if (error instanceof GrabError || error instanceof DownloadClientError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}
