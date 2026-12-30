import {
  MEDIA_REQUEST_PENDING_LIMIT,
  type CreateMediaRequest,
  type CreateMediaRequestResponse,
  type MediaRequestDto,
  type MediaRequestListDto,
  type MediaRequestListQuery,
  type MediaRequestModule,
} from '@mediarr/shared';
import type { LibraryStatusStore } from '@mediarr/module-discover';
import type { SessionData } from '../auth/sessions.js';
import { CodedError } from '../lib/coded-error.js';
import type { KeyedQueue } from '../lib/keyed-queue.js';
import type { AddRequestService } from '../mcp/add-request.js';
import {
  fromTmdb,
  lookUpTitle,
  typeOf,
  type TitleProviders,
} from '../titles/lookup.js';
import { createShownModules, type ShownModulesDeps } from '../titles/shown-modules.js';
import type { MediaRequestRow, MediaRequestStore, UndoOutcome } from './store.js';

export interface MediaRequestServiceDeps extends TitleProviders, ShownModulesDeps {
  store: MediaRequestStore;
  library: LibraryStatusStore;
  /** The add flow of #218. An approval adds nothing by itself. */
  addRequest: Pick<AddRequestService, 'addMovie' | 'addSeries'>;
  queue: KeyedQueue;
  now?: () => Date;
}

export interface MediaRequestService {
  /** `scope: 'all'` is for admins only. */
  list(query: MediaRequestListQuery, session: SessionData): Promise<MediaRequestListDto>;
  /** An admin's own request is approved at once. */
  create(request: CreateMediaRequest, session: SessionData): Promise<CreateMediaRequestResponse>;
  /** Takes back one's own request while it is pending. */
  cancel(id: string, session: SessionData): Promise<void>;
  // The rest is for admins; the routes check that.
  approve(id: string, session: SessionData): Promise<MediaRequestDto>;
  decline(id: string, session: SessionData): Promise<MediaRequestDto>;
  undo(id: string, session: SessionData): Promise<MediaRequestDto>;
}

const isAdmin = ({ role }: SessionData) => role === 'admin';

export function createMediaRequestService(deps: MediaRequestServiceDeps): MediaRequestService {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const shownModules = createShownModules(deps);

  async function toDtos(rows: MediaRequestRow[], session: SessionData): Promise<MediaRequestDto[]> {
    const at = now();
    const statusesOf = (module: MediaRequestModule) =>
      deps.library.statuses(
        typeOf(module),
        [...new Set(rows.filter((row) => row.module === module).map(({ tmdbId }) => tmdbId))],
        at,
      );
    const [movies, tv] = await Promise.all([statusesOf('movies'), statusesOf('tv')]);
    return rows.map(({ requestedAt, decidedAt, decidedBy, ...row }) => {
      const found = (row.module === 'movies' ? movies : tv).get(row.tmdbId);
      return {
        ...row,
        requestedAt: requestedAt.toISOString(),
        decidedAt: decidedAt?.toISOString() ?? null,
        decidedBy: isAdmin(session) ? decidedBy : null,
        libraryStatus: found?.status ?? 'not_in_library',
        libraryId: found?.libraryId ?? null,
      };
    });
  }

  async function find(id: string): Promise<MediaRequestRow> {
    const row = await store.get(id);
    if (row === null) throw new CodedError(404, 'not_found');
    return row;
  }

  async function answer(id: string, session: SessionData): Promise<MediaRequestDto> {
    const [dto] = await toDtos([await find(id)], session);
    return dto!;
  }

  /**
   * Whatever changes a request waits for what else happens to its title. An
   * approval asks TMDB in the middle, too long to hold a lock in the database.
   */
  const forTitle = <T>(
    { module, tmdbId }: Pick<MediaRequestRow, 'module' | 'tmdbId'>,
    work: () => Promise<T>,
  ) => deps.queue(`${module}:${tmdbId}`, work);

  /**
   * Adds the title and answers its id, if this request is what added it. The id
   * is stored before the title is added: when an approval is cut short after
   * that, the next one still knows the title as its own.
   */
  async function add({ id, module, tmdbId }: MediaRequestRow): Promise<string | null> {
    const newId = await store.reserveTitleId(id);
    if (newId === null) throw new CodedError(404, 'not_found');
    const outcome = await fromTmdb(async () => {
      if (module === 'tv') {
        const added = await deps.addRequest.addSeries({ tmdbId, newId });
        return added.status === 'tracked' ? { ...added, id: added.detail.series.id } : added;
      }
      const added = await deps.addRequest.addMovie({ tmdbId, newId });
      return added.status === 'tracked' ? { ...added, id: added.detail.id } : added;
    });
    switch (outcome.status) {
      case 'tracked':
        return outcome.id === newId ? newId : null;
      case 'provider_not_configured':
        throw new CodedError(503, 'provider_not_configured');
      case 'not_found':
        throw new CodedError(404, 'title_not_found');
      case 'title_conflict':
        throw new CodedError(409, 'title_conflict');
    }
  }

  /** Decides a pending request, within `forTitle`. If adding fails, it stays pending. */
  async function decide(
    id: string,
    status: 'approved' | 'declined',
    session: SessionData,
  ): Promise<void> {
    const request = await find(id);
    if (request.status !== 'pending') throw new CodedError(409, 'already_decided');
    const addedTitleId = status === 'approved' ? await add(request) : null;
    const decision = { status, decidedBy: session.userId, decidedAt: now(), addedTitleId };
    // Nobody else decides it meanwhile, but it goes away with the user who made it.
    if (!(await store.decide(id, decision))) throw new CodedError(404, 'not_found');
  }

  async function decideAndAnswer(
    id: string,
    status: 'approved' | 'declined',
    session: SessionData,
  ): Promise<MediaRequestDto> {
    await forTitle(await find(id), () => decide(id, status, session));
    return answer(id, session);
  }

  return {
    async list({ scope, ...filter }, session) {
      if (scope === 'all' && !isAdmin(session)) throw new CodedError(403, 'forbidden');
      const { rows, total } = await store.list({
        ...filter,
        modules: await shownModules(session),
        ...(scope === 'own' && { requestedBy: session.userId }),
      });
      return { requests: await toDtos(rows, session), total };
    },

    async create(request, session) {
      const { module, tmdbId } = request;
      const modules = await shownModules(session);
      // As on Discover, a title of a hidden module does not exist.
      if (!modules.includes(module)) {
        throw new CodedError(404, 'title_not_found');
      }
      return forTitle(request, async () => {
        const known = await deps.library.statuses(typeOf(module), [tmdbId], now());
        const status = known.get(tmdbId)?.status;
        if (status === 'requested') throw new CodedError(409, 'already_requested');
        if (status !== undefined) throw new CodedError(409, 'already_in_library');
        const { title, year, posterUrl } = await lookUpTitle(deps, request);
        const created = await store.create(
          { module, tmdbId, title, year, posterUrl, requestedBy: session.userId },
          isAdmin(session) ? null : { pending: MEDIA_REQUEST_PENDING_LIMIT, modules },
        );
        if (created.status === 'no_user') throw new CodedError(401, 'unauthenticated');
        if (created.status !== 'created') throw new CodedError(409, created.status);
        let approvalError: string | null = null;
        if (isAdmin(session)) {
          try {
            await decide(created.id, 'approved', session);
          } catch (error) {
            if (!(error instanceof CodedError)) throw error;
            approvalError = error.code;
          }
        }
        return { request: await answer(created.id, session), approvalError };
      });
    },

    async cancel(id, session) {
      const request = await find(id);
      // As if it did not exist: nobody learns what others asked for.
      if (request.requestedBy.id !== session.userId) throw new CodedError(404, 'not_found');
      await forTitle(request, async () => {
        if (!(await store.removePending(id))) throw new CodedError(409, 'already_decided');
      });
    },

    approve: (id, session) => decideAndAnswer(id, 'approved', session),
    decline: (id, session) => decideAndAnswer(id, 'declined', session),

    async undo(id, session) {
      const outcome: UndoOutcome = await forTitle(await find(id), () => store.undo(id));
      if (outcome !== 'undone') throw new CodedError(409, outcome);
      return answer(id, session);
    },
  };
}
