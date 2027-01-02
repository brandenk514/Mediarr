import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  PROGRESS_FLAG_TYPE,
  PROGRESS_TITLE_TYPE,
  type ListeningBookmarkDto,
  type ListeningBookmarkRequest,
  type ListeningBookmarksDto,
  type ListeningSessionsDto,
  type ListeningSessionsQuery,
  type ListeningTitleType,
  type ProgressContinueDto,
  type ProgressFlagType,
  type ProgressLookupDto,
  type ProgressLookupTitleDto,
  type ProgressLookupType,
  type ProgressNotInterestedRequest,
  type ProgressPlayedRequest,
  type ProgressReportRequest,
  type ProgressReportResponseDto,
  type ProgressResetRequest,
  type ProgressSeriesDto,
  type ProgressTitleDto,
  type ProgressTitleType,
  type ProgressUndoDto,
  type RootFolderModule,
} from '@mediarr/shared';
import type { SessionData, SessionStore } from '../auth/sessions.js';
import { evenWithoutRedis } from '../lib/redis.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import type { ModuleAccess } from '../playback/service.js';
import type { TitleStore } from '../titles/store.js';
import type { ListeningStore } from './listening-store.js';
import { audiobookRule, toStateDto } from './rules.js';
import type { ContinueEntry, ProgressChange, ProgressStore, RememberChange } from './store.js';

/** Longer than any message with an Undo button stays on the screen. */
const UNDO_TTL_SECONDS = 60 * 60;

const MODULES: Record<ProgressTitleType | ProgressFlagType, RootFolderModule> = {
  episode: 'tv',
  series: 'tv',
  movie: 'movies',
  album: 'music',
  book: 'books',
  audiobook: 'audiobooks',
};

const CONTINUE_TYPES = ['series', 'movie', 'book', 'audiobook'] as const;
type ContinueType = (typeof CONTINUE_TYPES)[number];
type ContinueTile = ProgressContinueDto['items'][number]['title'];

const DATE = z.string().transform((text) => new Date(text));

/** A `ProgressChange` as it comes back from Redis. */
const STORED_CHANGE = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('played'),
    type: PROGRESS_TITLE_TYPE,
    at: DATE,
    rows: z.array(
      z.object({
        id: z.string(),
        before: z
          .object({
            positionMs: z.number().nullable(),
            durationMs: z.number().nullable(),
            place: z.string().nullable(),
            fraction: z.number().nullable(),
            // Not in a change from before an upgrade.
            isEnded: z.boolean().default(false),
            playedAt: DATE.nullable(),
            recordedAt: DATE,
          })
          .nullable(),
      }),
    ),
  }),
  z.object({
    kind: z.literal('not-interested'),
    title: z.object({ type: PROGRESS_FLAG_TYPE, id: z.string() }),
    at: DATE,
    before: DATE.nullable(),
    after: DATE.nullable(),
  }),
]);

/** Static error codes only. */
export class ProgressError extends Error {
  constructor(
    readonly status: number,
    readonly code: 'not_found' | 'no_file' | 'undo_expired',
  ) {
    super(code);
    this.name = 'ProgressError';
  }
}

export interface ProgressServiceDeps {
  store: ProgressStore;
  listening: ListeningStore;
  /** From which percentage on an audiobook counts as played, if an admin chose one. */
  audiobookPlayedFrom: () => Promise<number | null>;
  titles: Pick<TitleStore, 'series' | 'movies' | 'books' | 'audiobooks'>;
  /** Holds what Undo puts back, until it expires. */
  undos: SessionStore;
  visibility: Pick<ModuleVisibilityStore, 'getHidden'>;
  mayOpenModule: ModuleAccess;
}

export interface LookupTitle {
  type: ProgressLookupType;
  id: string;
}

/** Everything is about the user of the session: no method takes another one. */
export interface ProgressService {
  report(request: ProgressReportRequest, session: SessionData): Promise<ProgressReportResponseDto>;
  setPlayed(request: ProgressPlayedRequest, session: SessionData): Promise<ProgressUndoDto>;
  reset(request: ProgressResetRequest, session: SessionData): Promise<ProgressUndoDto>;
  setNotInterested(
    request: ProgressNotInterestedRequest,
    session: SessionData,
  ): Promise<ProgressUndoDto>;
  undo(undoId: string, session: SessionData): Promise<void>;
  title(type: ProgressTitleType, id: string, session: SessionData): Promise<ProgressTitleDto>;
  series(id: string, session: SessionData): Promise<ProgressSeriesDto>;
  toContinue(
    limit: number,
    session: SessionData,
    types?: readonly ContinueType[],
  ): Promise<ProgressContinueDto>;
  /** Many titles at once, without those of modules that the user may not open (#614). */
  lookUp(titles: readonly LookupTitle[], session: SessionData): Promise<ProgressLookupDto>;
  bookmarks(
    type: ListeningTitleType,
    id: string,
    session: SessionData,
  ): Promise<ListeningBookmarksDto>;
  addBookmark(
    request: ListeningBookmarkRequest,
    session: SessionData,
  ): Promise<ListeningBookmarkDto>;
  editBookmark(
    id: string,
    note: string | null,
    session: SessionData,
  ): Promise<ListeningBookmarkDto>;
  deleteBookmark(id: string, session: SessionData): Promise<void>;
  /** When the user listened to what, the latest first. */
  sessions(query: ListeningSessionsQuery, session: SessionData): Promise<ListeningSessionsDto>;
  deleteSession(id: string, session: SessionData): Promise<void>;
}

export function createProgressService(deps: ProgressServiceDeps): ProgressService {
  const { store, listening, titles, undos } = deps;

  async function checkAccess(
    type: ProgressTitleType | ProgressFlagType,
    session: SessionData,
  ): Promise<void> {
    // eslint-disable-next-line security/detect-object-injection -- one of our own type names
    if (!(await deps.mayOpenModule(session, MODULES[type]))) {
      throw new ProgressError(404, 'not_found');
    }
  }

  /** The clock of a device can be ahead; its updates must not block later ones. */
  function recordedTime(text: string): Date {
    return new Date(Math.min(Date.parse(text), Date.now()));
  }

  /** What a report about an audiobook says beyond the position (#417). */
  async function listeningOf(request: ProgressReportRequest) {
    if (request.title.type !== 'audiobook') return undefined;
    const rule = audiobookRule(await deps.audiobookPlayedFrom());
    if (!('session' in request) || request.session === undefined) return { rule };
    // By a clock that is ahead, the start is as much too late as the report.
    const ahead =
      Date.parse(request.recordedAt) - recordedTime(request.recordedAt).getTime();
    const startedAt = new Date(Date.parse(request.session.startedAt) - ahead);
    return { rule, session: { ...request.session, startedAt } };
  }

  /** Finer than a word in a long book; the database cannot hold any number close to 0. */
  function roundFraction(fraction: number): number {
    return Math.round(Math.min(fraction, 1) * 1e6) / 1e6;
  }

  // The user is part of the key, so that an id is of no use to anyone else.
  const undoKey = (userId: string, undoId: string) => `progress-undo:${userId}:${undoId}`;

  function remember(userId: string, undoId: string): RememberChange {
    return (change: ProgressChange) =>
      undos.set(undoKey(userId, undoId), JSON.stringify(change), UNDO_TTL_SECONDS);
  }

  function checkOutcome(outcome: 'done' | 'not_found' | 'no_file'): void {
    if (outcome === 'not_found') throw new ProgressError(404, 'not_found');
    if (outcome === 'no_file') throw new ProgressError(409, 'no_file');
  }

  function orNotFound<T>(found: T | null): T {
    if (found === null) throw new ProgressError(404, 'not_found');
    return found;
  }

  /** Hidden modules count as closed here: this is about what pages show by themselves. */
  async function shownModules(session: SessionData): Promise<Set<RootFolderModule>> {
    const hidden = await deps.visibility.getHidden();
    const shown = new Set<RootFolderModule>();
    for (const moduleId of new Set(Object.values(MODULES))) {
      if (!hidden.includes(moduleId) && (await deps.mayOpenModule(session, moduleId))) {
        shown.add(moduleId);
      }
    }
    return shown;
  }

  async function lookUpType(
    userId: string,
    type: ProgressLookupType,
    ids: readonly string[],
  ): Promise<ProgressLookupTitleDto[]> {
    if (type !== 'series') {
      const found = await store.lookUp(userId, type, ids);
      return [...found].map(([id, { state, canPlay }]) => ({
        ...{ type, id, canPlay, episode: null },
        ...toStateDto(state),
      }));
    }
    const found = await store.overviews(userId, ids);
    return ids.map((id) => {
      const { play = null, current = null, played = false } = found.get(id) ?? {};
      const state = toStateDto(current?.state ?? null);
      return { type, id, canPlay: play !== null, episode: play, ...state, played };
    });
  }

  async function tiles(entries: ContinueEntry[]): Promise<Map<string, ContinueTile>> {
    const ids = (type: ContinueEntry['title']['type']) =>
      entries.filter(({ title }) => title.type === type).map(({ title }) => title.id);
    const rows = await Promise.all([
      titles.series(ids('series')),
      titles.movies(ids('movie')),
      titles.books(ids('book')),
      titles.audiobooks(ids('audiobook')),
    ]);
    return new Map(rows.flat().map(({ title }) => [title.id, title]));
  }

  return {
    async report(request, session) {
      const { title } = request;
      await checkAccess(title.type, session);
      const position =
        'place' in request
          ? { place: request.place, fraction: roundFraction(request.fraction) }
          : { positionMs: request.positionMs, durationMs: request.durationMs ?? null };
      const result = await store.report(
        session.userId,
        title,
        position,
        recordedTime(request.recordedAt),
        await listeningOf(request),
      );
      if (result === null) throw new ProgressError(404, 'not_found');
      return { applied: result.applied, state: toStateDto(result.state) };
    },

    async setPlayed({ title, played, recordedAt }, session) {
      await checkAccess(title.type, session);
      const undoId = randomUUID();
      checkOutcome(
        await store.setPlayed(
          session.userId,
          title,
          played,
          recordedAt === undefined ? null : recordedTime(recordedAt),
          remember(session.userId, undoId),
        ),
      );
      return { undoId };
    },

    async reset({ title, recordedAt }, session) {
      await checkAccess(title.type, session);
      const undoId = randomUUID();
      checkOutcome(
        await store.reset(
          session.userId,
          title,
          recordedAt === undefined ? null : recordedTime(recordedAt),
          remember(session.userId, undoId),
        ),
      );
      return { undoId };
    },

    async setNotInterested({ title, notInterested }, session) {
      await checkAccess(title.type, session);
      const undoId = randomUUID();
      checkOutcome(
        await store.setNotInterested(
          session.userId,
          title,
          notInterested,
          remember(session.userId, undoId),
        ),
      );
      return { undoId };
    },

    async undo(undoId, session) {
      const key = undoKey(session.userId, undoId);
      const stored = await undos.get(key);
      if (stored === null) throw new ProgressError(404, 'undo_expired');
      await store.undo(session.userId, STORED_CHANGE.parse(JSON.parse(stored)));
      // It is undone. Without Redis, what Undo needed goes away later.
      await evenWithoutRedis(undos.del(key), () => undefined);
    },

    async title(type, id, session) {
      await checkAccess(type, session);
      const found = await store.title(session.userId, { type, id });
      if (found === null) throw new ProgressError(404, 'not_found');
      const { state, notInterested, hasFile } = found;
      return { ...toStateDto(state), notInterested, hasFile };
    },

    async series(id, session) {
      await checkAccess('series', session);
      const found = await store.series(session.userId, id);
      if (found === null) throw new ProgressError(404, 'not_found');
      return {
        notInterested: found.notInterested,
        played: found.played,
        hasFile: found.hasFile,
        current: found.current,
        play: found.play,
        episodes: found.episodes.map(({ episodeId, state }) => ({
          episodeId,
          ...toStateDto(state),
        })),
      };
    },

    async lookUp(wanted, session) {
      const shown = await shownModules(session);
      const byType = new Map<ProgressLookupType, Set<string>>();
      for (const { type, id } of wanted) {
        // eslint-disable-next-line security/detect-object-injection -- one of our own type names
        if (!shown.has(MODULES[type])) continue;
        byType.set(type, (byType.get(type) ?? new Set()).add(id));
      }
      const found = await Promise.all(
        [...byType].map(([type, ids]) => lookUpType(session.userId, type, [...ids])),
      );
      return { titles: found.flat() };
    },

    async toContinue(limit, session, wanted = CONTINUE_TYPES) {
      const shown = await shownModules(session);
      // eslint-disable-next-line security/detect-object-injection -- one of our own type names
      const types = new Set(wanted.filter((type) => shown.has(MODULES[type])));
      const entries = (await store.toContinue(session.userId, types)).slice(0, limit);
      const byId = await tiles(entries);
      return {
        items: entries.flatMap(({ title, episode, state, canPlay }) => {
          const tile = byId.get(title.id);
          // Removed between the two queries.
          return tile === undefined ? [] : [{ title: tile, episode, canPlay, ...toStateDto(state) }];
        }),
      };
    },

    async bookmarks(type, id, session) {
      await checkAccess(type, session);
      return { bookmarks: orNotFound(await listening.bookmarks(session.userId, id)) };
    },

    async addBookmark({ title, positionMs, note }, session) {
      await checkAccess(title.type, session);
      return orNotFound(
        await listening.addBookmark(session.userId, title.id, positionMs, note ?? null),
      );
    },

    async editBookmark(id, note, session) {
      await checkAccess('audiobook', session);
      return orNotFound(await listening.editBookmark(session.userId, id, note));
    },

    async deleteBookmark(id, session) {
      await checkAccess('audiobook', session);
      if (!(await listening.deleteBookmark(session.userId, id))) {
        throw new ProgressError(404, 'not_found');
      }
    },

    async sessions({ id, limit, offset }, session) {
      if (!(await deps.mayOpenModule(session, MODULES.audiobook))) return { sessions: [], total: 0 };
      return listening.sessions(session.userId, id ?? null, limit, offset);
    },

    async deleteSession(id, session) {
      await checkAccess('audiobook', session);
      if (!(await listening.deleteSession(session.userId, id))) {
        throw new ProgressError(404, 'not_found');
      }
    },
  };
}
