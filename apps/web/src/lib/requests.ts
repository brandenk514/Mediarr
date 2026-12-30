import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  LIST_PAGE_LIMIT_MAX,
  type CreateMediaRequest,
  type DiscoverTitleDto,
  type DiscoverWorkDto,
  type MediaRequestDto,
  type MediaRequestListQuery,
  type MediaRequestModule,
  type MediaRequestStatus,
  type VideoModule,
} from '@mediarr/shared';
import { api } from './api';
import { useAuth } from './auth';
import { requestErrorText, requestReasonText } from './error-text';
import {
  DISCOVER_PATH,
  refreshLibraryStatus,
  type DiscoverType,
  type VideoType,
} from './discover';
import { titleAddress } from './titles';
import { useShowToast } from './toast';

/** Asking for titles that are not in the library (#344). */

export const REQUESTS_PATH = '/requests';

export type RequestedTitle =
  | Pick<DiscoverTitleDto, 'type' | 'tmdbId' | 'title' | 'status' | 'libraryId'>
  /** An album or a book (#616). */
  | Pick<DiscoverWorkDto, 'type' | 'providerId' | 'title' | 'status' | 'libraryId'>;

export function moduleOf(type: VideoType): VideoModule {
  return type === 'movie' ? 'movies' : 'tv';
}

/** What the server is asked for. */
function newRequest(title: RequestedTitle): CreateMediaRequest {
  if ('tmdbId' in title) return { module: moduleOf(title.type), tmdbId: title.tmdbId };
  const { type, providerId } = title;
  return { module: type === 'album' ? 'music' : 'books', providerId };
}

const KIND_OF = { movies: 'movie', tv: 'series', music: 'album', books: 'book' } as const;

export function requestKind<M extends MediaRequestModule>({ module }: { module: M }) {
  return KIND_OF[module];
}

/** Where its title is: in the library or on Discover. Null when that is hidden. */
export function requestAddress(
  request: Pick<MediaRequestDto, 'module' | 'providerId' | 'libraryId'>,
  /** From `useShownKinds`. */
  shown: readonly DiscoverType[] | undefined,
): string | null {
  const kind = requestKind(request);
  if (request.libraryId !== null) return titleAddress(kind, request.libraryId);
  return shown?.includes(kind) === false ? null : `${DISCOVER_PATH}/${kind}/${request.providerId}`;
}

/** Where the buttons of a request are on the Requests page. */
export function buttonsId({ id }: MediaRequestDto): string {
  return `request-${id}`;
}

export function firstButton(request: MediaRequestDto): HTMLElement | null {
  return document.getElementById(buttonsId(request))?.querySelector('button') ?? null;
}

/** Admins see everyone's requests, others their own. */
export function useRequestScope(): 'all' | 'own' {
  return useAuth().user?.role === 'admin' ? 'all' : 'own';
}

function requestsKey(scope: 'all' | 'own', status: MediaRequestStatus, ...more: string[]) {
  return ['requests', scope, status, ...more];
}

/** Every request that matches, however many pages that takes, the newest first. */
async function allRequests(
  query: Omit<MediaRequestListQuery, 'limit' | 'offset'>,
): Promise<MediaRequestDto[]> {
  // A new request moves the others to the next page, so one can come twice.
  const found = new Map<string, MediaRequestDto>();
  let offset = 0;
  for (;;) {
    const { requests, total } = await api.requests({ ...query, limit: LIST_PAGE_LIMIT_MAX, offset });
    for (const request of requests) found.set(request.id, request);
    offset += requests.length;
    if (requests.length === 0 || offset >= total) return [...found.values()];
  }
}

/** All requests that wait for approval. */
export function usePendingRequests({
  enabled = true,
  ...options
}: { enabled?: boolean; staleTime?: number; refetchInterval?: number } = {}) {
  const scope = useRequestScope();
  return useQuery({
    queryKey: requestsKey(scope, 'pending'),
    queryFn: () => allRequests({ scope, status: 'pending' }),
    enabled,
    ...options,
  });
}

/** All that are approved and in the library, without anything to watch, hear or read yet. */
export function useRequestsOnTheWay() {
  const scope = useRequestScope();
  return useQuery({
    queryKey: requestsKey(scope, 'approved', 'on_the_way'),
    queryFn: () => allRequests({ scope, status: 'approved', library: 'on_the_way' }),
  });
}

const PAGE_SIZE = 100;

/** Those that can be watched, heard or read, a page at a time: over the years, that is most of them. */
export function useReadyRequests() {
  const scope = useRequestScope();
  return useInfiniteQuery({
    queryKey: requestsKey(scope, 'approved', 'ready'),
    queryFn: ({ pageParam }) =>
      api.requests({
        ...{ scope, status: 'approved', library: 'ready' },
        ...{ limit: PAGE_SIZE, offset: pageParam },
      }),
    initialPageParam: 0,
    getNextPageParam: ({ requests, total }, _pages, offset) => {
      const next = offset + requests.length;
      return requests.length > 0 && next < total ? next : undefined;
    },
  });
}

/** How many requests an admin has to decide; 0 for anyone else. Asks again every minute. */
export function usePendingCount(): number {
  const isAdmin = useRequestScope() === 'all';
  const { data } = usePendingRequests({ enabled: isAdmin, refetchInterval: 60_000 });
  return isAdmin ? (data?.length ?? 0) : 0;
}

/** What an approval or its undoing changes: the title is in the library, or no longer. */
export async function refreshRequests(queryClient: QueryClient): Promise<void> {
  for (const key of ['home', 'calendar', 'search', 'movies', 'tv', 'music', 'books']) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
  await refreshLibraryStatus(queryClient);
}

/**
 * Who asked for a title of Discover, if anyone. `request` is missing when it is
 * someone else's and the user is no admin: only that there is one is known then.
 */
export function useTitleRequest(title: RequestedTitle | undefined): {
  request: MediaRequestDto | undefined;
  /** "Requested by Sam"; null when nobody asked for it. */
  requestedText: string | null;
} {
  const { t } = useTranslation();
  const userId = useAuth().user?.id;
  // Many tiles ask at once, and again whenever more of them show up.
  const { data } = usePendingRequests({ staleTime: 30_000 });
  if (title === undefined || title.libraryId !== null) {
    return { request: undefined, requestedText: null };
  }
  const id = 'tmdbId' in title ? String(title.tmdbId) : title.providerId;
  const request = data?.find(
    (one) => requestKind(one) === title.type && one.providerId === id,
  );
  if (request === undefined) {
    return { request, requestedText: title.status === 'requested' ? t('requests.requested') : null };
  }
  const { id: askedBy, username } = request.requestedBy;
  return {
    request,
    requestedText:
      askedBy === userId ? t('requests.requested') : t('requests.by', { name: username }),
  };
}

export type RequestAction = 'request' | 'cancel' | 'approve';

/** What the user can do about a title that is not in the library, and doing it. */
export function useRequestAction(title: RequestedTitle): {
  /** Null when someone else asked for it already. */
  action: RequestAction | null;
  isBusy: boolean;
  /** Resolves when the page shows the outcome, also after a failure. */
  run: () => Promise<void>;
} {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const show = useShowToast();
  const isAdmin = useRequestScope() === 'all';
  const { request, requestedText } = useTitleRequest(title);
  const { type, title: name } = title;

  let next: RequestAction | null = null;
  if (request !== undefined) next = isAdmin ? 'approve' : 'cancel';
  else if (requestedText === null) next = 'request';

  async function save(): Promise<string> {
    if (request === undefined) {
      const { request: made, approvalError } = await api.createRequest(newRequest(title));
      if (approvalError !== null) {
        const reason = requestReasonText(t, approvalError, type) ?? t('errors.unknown');
        return t('requests.done.notApproved', { name, reason });
      }
      return made.status === 'approved'
        ? t('requests.done.requestedAndApproved', { name })
        : t('requests.done.requested', { name });
    }
    if (isAdmin) {
      await api.approveRequest(request.id);
      return t('requests.done.approved', { name });
    }
    await api.cancelRequest(request.id);
    return t('requests.done.cancelled', { name });
  }

  const mutation = useMutation({
    // Which action it is only matters below, while it runs.
    mutationFn: (_action: RequestAction) => save(),
    onSuccess: (text) => show({ text }),
    onError: (error) => show({ text: requestErrorText(t, error, type) }),
    // Also after a failure, which often means that somebody else was faster.
    // Until then the button shows the old state, and must not be used again.
    onSettled: () => refreshRequests(queryClient),
  });
  // The requests and Discover load one after the other, and disagree in between.
  // The button must not go away then: it has the focus.
  const action = mutation.isPending ? mutation.variables : next;
  return {
    action,
    isBusy: mutation.isPending,
    run: async () => {
      if (action === null || mutation.isPending) return;
      await mutation.mutateAsync(action).catch(() => undefined);
    },
  };
}
