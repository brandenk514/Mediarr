import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  backdropUrlsFor,
  VIDEO_MODULE,
  WATCHLIST_TITLE,
  type ListQuery,
  type VideoModule,
  type WatchlistAddResponse,
  type WatchlistDto,
  type WatchlistIdsDto,
  type WatchlistRemoveResponse,
  type WatchlistTitle,
} from '@mediarr/shared';
import type { LibraryStatusStore } from '@mediarr/module-discover';
import type { SessionData, SessionStore } from '../auth/sessions.js';
import { CodedError } from '../lib/coded-error.js';
import { evenWithoutRedis } from '../lib/redis.js';
import { lookUpTitle, typeOf, type TitleProviders } from '../titles/lookup.js';
import { createShownModules, type ShownModulesDeps } from '../titles/shown-modules.js';
import type { AddOutcome, WatchlistRow, WatchlistStore } from './store.js';

/** Longer than any message with an Undo button stays on the screen. */
const UNDO_TTL_SECONDS = 60 * 60;

/** What Undo puts back, as it is kept until then. */
const REMOVED = WATCHLIST_TITLE.extend({
  title: z.string(),
  year: z.number().nullable(),
  releaseDate: z.string().nullable(),
  posterUrl: z.string().nullable(),
  backdropPath: z.string().nullable(),
  addedAt: z.coerce.date(),
});

export interface WatchlistServiceDeps extends TitleProviders, ShownModulesDeps {
  store: WatchlistStore;
  library: LibraryStatusStore;
  /** Holds what was removed, until its Undo expires. */
  undos: SessionStore;
  now?: () => Date;
}

/** Everything is about the user of the session: no method takes another one. */
export interface WatchlistService {
  list(query: ListQuery, session: SessionData): Promise<WatchlistDto>;
  ids(session: SessionData): Promise<WatchlistIdsDto>;
  /** Does nothing for a title that is on the list already. */
  add(title: WatchlistTitle, session: SessionData): Promise<WatchlistAddResponse>;
  remove(title: WatchlistTitle, session: SessionData): Promise<WatchlistRemoveResponse>;
  undoRemove(undoId: string, session: SessionData): Promise<void>;
}

function checkOutcome(outcome: AddOutcome): void {
  if (outcome === 'full') throw new CodedError(409, 'watchlist_full');
  if (outcome === 'no_user') throw new CodedError(401, 'unauthenticated');
}

export function createWatchlistService(deps: WatchlistServiceDeps): WatchlistService {
  const { store, library, undos } = deps;
  const now = deps.now ?? (() => new Date());
  const shownModules = createShownModules(deps, VIDEO_MODULE.options);
  // The user is part of the key, so that an id is of no use to anyone else.
  const undoKey = (userId: string, undoId: string) => `watchlist-undo:${userId}:${undoId}`;

  function statusesOf(module: VideoModule, rows: WatchlistRow[], at: Date) {
    const ids = rows.filter((row) => row.module === module).map(({ tmdbId }) => tmdbId);
    return library.statuses(typeOf(module), ids, at);
  }

  return {
    async list(query, session) {
      const modules = await shownModules(session);
      const { rows, total } = await store.list(session.userId, { ...query, modules });
      const at = now();
      const [movies, tv] = await Promise.all([
        statusesOf('movies', rows, at),
        statusesOf('tv', rows, at),
      ]);
      return {
        titles: rows.map(({ addedAt: _, backdropPath, ...row }) => {
          const found = (row.module === 'movies' ? movies : tv).get(row.tmdbId);
          return {
            ...row,
            backdropUrl: backdropUrlsFor({ backdropPath }).backdropUrl,
            libraryStatus: found?.status ?? 'not_in_library',
            libraryId: found?.libraryId ?? null,
          };
        }),
        total,
      };
    },

    ids: async (session) => ({ titles: await store.ids(session.userId) }),

    async add(title, session) {
      // As on Discover, a title of a hidden module does not exist.
      if (!(await shownModules(session)).includes(title.module)) {
        throw new CodedError(404, 'title_not_found');
      }
      if (await store.has(session.userId, title)) return { added: false };
      // The library's own titles can be added without TMDB.
      const details = (await store.libraryDetails(title)) ?? (await lookUpTitle(deps, title));
      const outcome = await store.add(session.userId, { ...title, ...details });
      checkOutcome(outcome);
      return { added: outcome === 'added' };
    },

    async remove(title, session) {
      const removed = await store.remove(session.userId, title);
      if (removed === null) return { undoId: null };
      let undoId: string | null = randomUUID();
      const key = undoKey(session.userId, undoId);
      // It is removed by now, also when Redis can't keep what Undo needs.
      await evenWithoutRedis(undos.set(key, JSON.stringify(removed), UNDO_TTL_SECONDS), () => {
        undoId = null;
      });
      return { undoId };
    },

    async undoRemove(undoId, session) {
      const key = undoKey(session.userId, undoId);
      const stored = await undos.get(key);
      if (stored === null) throw new CodedError(404, 'undo_expired');
      checkOutcome(await store.add(session.userId, REMOVED.parse(JSON.parse(stored))));
      // The title is back. Without Redis, what Undo needed goes away later.
      await evenWithoutRedis(undos.del(key), () => undefined);
    },
  };
}
