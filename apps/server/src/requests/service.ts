import {
  MEDIA_REQUEST_MODULE,
  MEDIA_REQUEST_PENDING_LIMIT,
  titleKey,
  type CreateMediaRequest,
  type CreateMediaRequestResponse,
  type MediaRequestDto,
  type MediaRequestListDto,
  type MediaRequestListQuery,
  type VideoModule,
} from '@mediarr/shared';
import type {
  LibraryStatus,
  LibraryStatusStore,
  WorkCatalogs,
  WorkRef,
  WorkStatusStore,
} from '@mediarr/module-discover';
import type { SessionData } from '../auth/sessions.js';
import { CodedError } from '../lib/coded-error.js';
import type { KeyedQueue } from '../lib/keyed-queue.js';
import type { AddRequestService } from '../mcp/add-request.js';
import {
  fromProvider,
  lookUpTitle,
  typeOf,
  type TitleProviders,
} from '../titles/lookup.js';
import { createShownModules, type ShownModulesDeps } from '../titles/shown-modules.js';
import type {
  Addition,
  MediaRequestRow,
  MediaRequestStore,
  NewMediaRequest,
  UndoOutcome,
} from './store.js';

export interface MediaRequestServiceDeps extends TitleProviders, ShownModulesDeps {
  store: MediaRequestStore;
  library: LibraryStatusStore;
  /** Where albums and books are looked up (#616), and what the library has of them. */
  works: WorkCatalogs;
  workLibrary: WorkStatusStore;
  /** The add flow of #218. An approval adds nothing by itself. */
  addRequest: Pick<
    AddRequestService,
    'addMovie' | 'addSeries' | 'addRequestedAlbum' | 'addRequestedBook'
  >;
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

const isVideo = (module: MediaRequestRow['module']): module is VideoModule =>
  module === 'movies' || module === 'tv';

/** A failed add, as an answer. */
const REFUSALS = {
  provider_not_configured: 503,
  not_found: 404,
  title_conflict: 409,
  creator_not_monitored: 409,
  unusable_title: 409,
} as const;

export function createMediaRequestService(deps: MediaRequestServiceDeps): MediaRequestService {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const shownModules = createShownModules(deps, MEDIA_REQUEST_MODULE.options);

  type Title = Pick<MediaRequestRow, 'module' | 'providerId'> & Omit<WorkRef, 'providerId'>;

  /** What the library has of each title, in their order. */
  async function statusesOf(titles: Title[]): Promise<(LibraryStatus | undefined)[]> {
    const at = now();
    const videos = (module: VideoModule) => {
      const ids = titles.filter((title) => title.module === module).map((t) => Number(t.providerId));
      return deps.library.statuses(typeOf(module), [...new Set(ids)], at);
    };
    const works = (module: 'music' | 'books') => {
      const refs = titles.filter((title) => title.module === module);
      return deps.workLibrary.statuses(module === 'music' ? 'album' : 'book', refs, at);
    };
    const [movies, tv, music, books] = await Promise.all([
      videos('movies'),
      videos('tv'),
      works('music'),
      works('books'),
    ]);
    return titles.map(({ module, providerId }) =>
      isVideo(module)
        ? (module === 'movies' ? movies : tv).get(Number(providerId))
        : (module === 'music' ? music : books).get(providerId),
    );
  }

  const toTitle = ({ module, providerId, title, year, creator, libraryTitleId }: MediaRequestRow) => ({
    ...{ module, providerId, title },
    creators: creator === null ? [] : [creator],
    releaseDate: year === null ? null : String(year).padStart(4, '0'),
    libraryId: libraryTitleId,
  });

  async function toDtos(rows: MediaRequestRow[], session: SessionData): Promise<MediaRequestDto[]> {
    const [statuses, profileNames] = await Promise.all([
      statusesOf(rows.map(toTitle)),
      store.profileNames(rows),
    ]);
    return rows.map((row, index) => {
      const { id, module, providerId, title, year, posterUrl, status, requestedBy } = row;
      const { requestedAt, decidedAt, decidedBy, creator } = row;
      const found = statuses[index];
      return {
        ...{ id, module, providerId, title, year, posterUrl, status, requestedBy },
        tmdbId: isVideo(row.module) ? Number(row.providerId) : null,
        creator: creator?.name ?? null,
        requestedAt: requestedAt.toISOString(),
        decidedAt: decidedAt?.toISOString() ?? null,
        decidedBy: isAdmin(session) ? decidedBy : null,
        libraryStatus: found?.status ?? 'not_in_library',
        libraryId: found?.libraryId ?? null,
        profileName: profileNames[index] ?? null,
      };
    });
  }

  /** The title as its provider has it now. Fails with a `CodedError`. */
  async function lookUp(
    request: CreateMediaRequest,
  ): Promise<{ title: Title; details: Omit<NewMediaRequest, 'requestedBy'> }> {
    if ('tmdbId' in request) {
      const { module, tmdbId } = request;
      const { title, year, posterUrl } = await lookUpTitle(deps, request);
      const common = { module, providerId: String(tmdbId), title };
      return {
        title: { ...common, creators: [], releaseDate: null },
        details: { ...common, year, posterUrl, creator: null },
      };
    }
    const { module } = request;
    const work = await fromProvider(() =>
      deps.works[module === 'music' ? 'album' : 'book'].find(request.providerId),
    );
    const creator = work?.creators[0];
    if (!work || !creator) throw new CodedError(404, 'title_not_found');
    // The current id, where the provider merged the one that was asked for.
    const { providerId, title, releaseDate, posterUrl } = work;
    const year = releaseDate === null ? null : Number(releaseDate.slice(0, 4));
    return {
      title: { ...work, module },
      details: { module, providerId, title, year, posterUrl, creator },
    };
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
   * approval asks the provider in the middle, too long to hold a lock in the database.
   */
  const forTitle = <T>(
    { module, providerId }: Pick<MediaRequestRow, 'module' | 'providerId'>,
    work: () => Promise<T>,
  ) => deps.queue(`${module}:${providerId}`, work);

  /**
   * An approval can find an artist or author whom an undo is about to remove
   * with their last title. Which of its makers it goes by, only the provider
   * says, so what changes the library's music happens one after the other, and
   * the same for books. Always within `forTitle`.
   */
  const inTurn = <T>(
    { module }: Pick<MediaRequestRow, 'module'>,
    work: () => Promise<T>,
  ) => (isVideo(module) ? work() : deps.queue(`${module} library`, work));

  /**
   * Adds the title and answers what of it this request added. The ids are
   * stored before anything is added: when an approval is cut short after that,
   * the next one still knows the title as its own.
   */
  async function add(request: MediaRequestRow): Promise<Addition & { providerId?: string }> {
    const { id, module, providerId } = request;
    const reserved = await store.reserveIds(id);
    if (reserved === null) throw new CodedError(404, 'not_found');
    const { titleId: newId, creatorId: newCreatorId } = reserved;
    const own = (added: string, creatorId: string | null = null): Addition => ({
      addedTitleId: added === newId ? newId : null,
      addedCreatorId: creatorId === newCreatorId ? newCreatorId : null,
      libraryTitleId: isVideo(module) ? null : added,
    });
    if (!isVideo(module)) {
      // The library may have got it by name since it was asked for, and adding
      // would refuse a second one.
      const [known] = await statusesOf([toTitle(request)]);
      if (known && known.libraryId !== null) return own(known.libraryId, newCreatorId);
    }
    const outcome = await fromProvider(async () => {
      const work = { providerId, newId, newCreatorId };
      switch (module) {
        case 'music':
          return deps.addRequest.addRequestedAlbum(work);
        case 'books':
          return deps.addRequest.addRequestedBook({ ...work, year: request.year });
        case 'tv': {
          const added = await deps.addRequest.addSeries({ tmdbId: Number(providerId), newId });
          return added.status === 'tracked'
            ? { status: added.status, id: added.detail.series.id, creatorId: null }
            : added;
        }
        case 'movies': {
          const added = await deps.addRequest.addMovie({ tmdbId: Number(providerId), newId });
          return added.status === 'tracked'
            ? { status: added.status, id: added.detail.id, creatorId: null }
            : added;
        }
      }
    });
    if (outcome.status === 'tracked') {
      const addition = own(outcome.id, outcome.creatorId);
      return 'providerId' in outcome ? { ...addition, providerId: outcome.providerId } : addition;
    }
    const { status } = outcome;
    throw new CodedError(REFUSALS[status], status === 'not_found' ? 'title_not_found' : status);
  }

  /** Decides a pending request, within `forTitle`. If adding fails, it stays pending. */
  async function decide(
    id: string,
    status: 'approved' | 'declined',
    session: SessionData,
  ): Promise<void> {
    const request = await find(id);
    if (request.status !== 'pending') throw new CodedError(409, 'already_decided');
    async function keep(addition: Addition): Promise<void> {
      const decision = { status, decidedBy: session.userId, decidedAt: now(), ...addition };
      // Nobody else decides it meanwhile, but it goes away with the user who made it.
      if (!(await store.decide(id, decision))) throw new CodedError(404, 'not_found');
    }
    if (status === 'approved') await inTurn(request, async () => keep(await add(request)));
    else await keep({ addedTitleId: null, addedCreatorId: null, libraryTitleId: null });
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
      const { module } = request;
      const modules = await shownModules(session);
      // As on Discover, a title of a hidden module does not exist.
      if (!modules.includes(module)) {
        throw new CodedError(404, 'title_not_found');
      }
      async function refuseKnown(title: Title): Promise<void> {
        const [known] = await statusesOf([title]);
        if (known?.status === 'requested') throw new CodedError(409, 'already_requested');
        if (known !== undefined) throw new CodedError(409, 'already_in_library');
      }
      const providerId = 'tmdbId' in request ? String(request.tmdbId) : request.providerId;
      return forTitle({ module, providerId }, async () => {
        // By the id first, which needs no provider.
        await refuseKnown({ module, providerId, title: '', creators: [], releaseDate: null });
        const { title, details } = await lookUp(request);
        // An album or book can also be there by its name, or by a newer id.
        if (!isVideo(module)) {
          await refuseKnown(title);
          // Approving would refuse it: no file could ever be told to be of this title.
          if (titleKey(title.title) === '') throw new CodedError(409, 'unusable_title');
        }
        const created = await store.create(
          { ...details, requestedBy: session.userId },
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
      const request = await find(id);
      const outcome: UndoOutcome = await forTitle(request, () =>
        inTurn(request, () => store.undo(id)),
      );
      if (outcome !== 'undone') throw new CodedError(409, outcome);
      return answer(id, session);
    },
  };
}
