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
  type DiscoverTitleDto,
  type MediaRequestDto,
  type MediaRequestStatus,
} from '@mediarr/shared';
import { api } from './api';
import { useAuth } from './auth';
import { requestErrorText, requestReasonText } from './error-text';
import { DISCOVER_PATH, type VideoType } from './discover';
import { titleAddress } from './titles';
import { useShowToast } from './toast';

/** Asking for titles that are not in the library (#344). */

export const REQUESTS_PATH = '/requests';

export type RequestedTitle = Pick<DiscoverTitleDto, 'type' | 'tmdbId' | 'title' | 'status' | 'libraryId'>;

const moduleOf = (type: VideoType) => (type === 'movie' ? 'movies' : 'tv');

export function requestKind({ module }: Pick<MediaRequestDto, 'module'>): VideoType {
  return module === 'movies' ? 'movie' : 'series';
}

/** Where its title is: in the library or on Discover. Null when that is hidden. */
export function requestAddress(
  request: Pick<MediaRequestDto, 'module' | 'tmdbId' | 'libraryId'>,
  hasDiscover: boolean,
): string | null {
  const kind = requestKind(request);
  if (request.libraryId !== null) return titleAddress(kind, request.libraryId);
  return hasDiscover ? `${DISCOVER_PATH}/${kind}/${request.tmdbId}` : null;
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

/** The newest requests that wait for approval, up to the largest page there is. */
export function usePendingRequests({
  enabled = true,
  ...options
}: { enabled?: boolean; staleTime?: number; refetchInterval?: number } = {}) {
  const scope = useRequestScope();
  return useQuery({
    queryKey: requestsKey(scope, 'pending'),
    queryFn: () => api.requests({ scope, status: 'pending', limit: LIST_PAGE_LIMIT_MAX }),
    enabled,
    ...options,
  });
}

/** The newest approved requests, as many as Home needs. */
export function useNewestApproved() {
  const scope = useRequestScope();
  return useQuery({
    queryKey: requestsKey(scope, 'approved', 'newest'),
    queryFn: () => api.requests({ scope, status: 'approved', limit: LIST_PAGE_LIMIT_MAX }),
  });
}

const PAGE_SIZE = 100;

/** Everything that was approved, a page at a time. */
export function useApprovedPages() {
  const scope = useRequestScope();
  return useInfiniteQuery({
    queryKey: requestsKey(scope, 'approved', 'pages'),
    queryFn: ({ pageParam }) =>
      api.requests({ scope, status: 'approved', limit: PAGE_SIZE, offset: pageParam }),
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
  return isAdmin ? (data?.total ?? 0) : 0;
}

/** Approved, in the library, and without anything to watch yet. */
export function isOnTheWay({ status, libraryStatus }: MediaRequestDto): boolean {
  return status === 'approved' && (libraryStatus === 'missing' || libraryStatus === 'not_released');
}

/** What an approval or its undoing changes: the title is in the library, or no longer. */
export async function refreshRequests(queryClient: QueryClient): Promise<void> {
  for (const key of ['home', 'calendar', 'search', 'movies', 'tv']) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['requests'] }),
    queryClient.invalidateQueries({ queryKey: ['discover'] }),
  ]);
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
  const module = moduleOf(title.type);
  const request = data?.requests.find(
    (one) => one.module === module && one.tmdbId === title.tmdbId,
  );
  if (request === undefined) {
    return { request, requestedText: title.status === 'requested' ? t('requests.requested') : null };
  }
  const { id, username } = request.requestedBy;
  return {
    request,
    requestedText:
      id === userId ? t('requests.requested') : t('requests.by', { name: username }),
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
  const { type, tmdbId, title: name } = title;

  let action: RequestAction | null = null;
  if (request !== undefined) action = isAdmin ? 'approve' : 'cancel';
  else if (requestedText === null) action = 'request';

  async function save(): Promise<string> {
    if (request === undefined) {
      const { request: made, approvalError } = await api.createRequest({
        module: moduleOf(type),
        tmdbId,
      });
      if (approvalError !== null) {
        const reason = requestReasonText(t, approvalError) ?? t('errors.unknown');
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
    mutationFn: save,
    onSuccess: (text) => show({ text }),
    onError: (error) => show({ text: requestErrorText(t, error) }),
    // Also after a failure, which often means that somebody else was faster.
    // Until then the button shows the old state, and must not be used again.
    onSettled: () => refreshRequests(queryClient),
  });
  return {
    action,
    isBusy: mutation.isPending,
    run: async () => {
      if (action === null || mutation.isPending) return;
      await mutation.mutateAsync().catch(() => undefined);
    },
  };
}
