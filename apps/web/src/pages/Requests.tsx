import { useRef, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { MediaRequestDto } from '@mediarr/shared';
import { Button, buttonClass } from '../components/Button';
import { PAGE_HEADING_CLASS, SECTION_HEADING_CLASS } from '../components/DiscoverSubPage';
import { RowList } from '../components/ListRow';
import { AlbumListenButton } from '../components/ListenButton';
import { PlayLink } from '../components/PlayLink';
import { RequestRow } from '../components/RequestRow';
import { waitingForText } from '../components/RequestsOnTheWay';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { DISCOVER_PATH, statusText, useShownTypes } from '../lib/discover';
import { watchFocus } from '../lib/lost-focus';
import { usePageTitle } from '../lib/page-title';
import { isStarted } from '../lib/play-time';
import { useTileProgress } from '../lib/progress';
import { useDecisions, type Decision } from '../lib/request-decisions';
import {
  firstButton,
  requestKind,
  usePendingRequests,
  useReadyRequests,
  useRequestScope,
  useRequestsOnTheWay,
} from '../lib/requests';
import { watchedTitle } from '../lib/watch';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className={SECTION_HEADING_CLASS}>{title}</h2>
      <RowList>{children}</RowList>
    </section>
  );
}

/** Something of it can be watched, heard or read. */
function ReadyRow({ request }: { request: MediaRequestDto }) {
  const { t } = useTranslation();
  const { title, libraryId, libraryStatus } = request;
  const kind = requestKind(request);
  const progress = useTileProgress(libraryId === null ? null : kind, libraryId ?? '');
  const watched =
    progress?.canPlay && libraryId !== null ? watchedTitle(kind, libraryId, progress.episode) : null;
  return (
    <RequestRow
      request={request}
      status={
        libraryStatus === 'partly_available' ? { text: statusText(t, libraryStatus) } : undefined
      }
      actions={
        watched ? (
          <PlayLink
            title={watched}
            name={title}
            isStarted={isStarted(progress!)}
            look="whiteRow"
          />
        ) : (
          kind === 'album' &&
          libraryId !== null &&
          progress?.canPlay && <AlbumListenButton id={libraryId} name={title} />
        )
      }
    />
  );
}

/** What users asked for, and for admins what to decide (#344). */
export default function Requests() {
  const { t } = useTranslation();
  usePageTitle(t('requests.title'));
  const isAdmin = useRequestScope() === 'all';
  const hasDiscover = useShownTypes()?.length !== 0;
  const pending = usePendingRequests();
  const approved = useRequestsOnTheWay();
  const watchable = useReadyRequests();
  const { decided, errors, isBusy, isApprovingAll, run, approveAll } = useDecisions();
  const waitingHeadingRef = useRef<HTMLHeadingElement>(null);

  const isElsewhere = ({ id }: MediaRequestDto) => !decided.has(id);
  const onTheWay = (approved.data ?? []).filter(isElsewhere);
  // One that just became ready moves the others to the next page, so one can come twice.
  const older = new Map(
    watchable.data?.pages.flatMap(({ requests }) => requests).map((one) => [one.id, one]),
  );
  const ready = [...older.values()].filter(isElsewhere);

  const open = (pending.data ?? []).filter(isElsewhere);
  // What was just decided keeps its place among them.
  const waiting = [...open, ...decided.values()].sort(
    (a, b) => b.requestedAt.localeCompare(a.requestedAt) || b.id.localeCompare(a.id),
  );

  async function decide(button: HTMLElement, request: MediaRequestDto, decision: Decision) {
    const rescueFocus = watchFocus(button);
    await run(request, decision);
    await rescueFocus(
      () => firstButton(request),
      () => waitingHeadingRef.current,
    );
  }

  async function decideAll({ currentTarget }: MouseEvent<HTMLElement>) {
    const rescueFocus = watchFocus(currentTarget);
    await approveAll(open.filter(({ id }) => !isBusy(id)));
    await rescueFocus(() => waitingHeadingRef.current);
  }

  function buttons(request: MediaRequestDto): ReactNode {
    const { id, title: name } = request;
    const button = (decision: Decision, text: string, label: string) => (
      // aria-disabled, not disabled: a click must not drop the keyboard focus.
      <Button
        key={decision}
        variant={decision === 'approve' ? 'accent' : 'neutral'}
        aria-label={label}
        aria-disabled={isBusy(id)}
        onClick={
          isBusy(id)
            ? undefined
            : ({ currentTarget }) => void decide(currentTarget, request, decision)
        }
      >
        {text}
      </Button>
    );
    if (decided.has(id)) {
      return button('undo', t('marks.undo'), t('requests.undoNamed', { name }));
    }
    if (!isAdmin) {
      return button('cancel', t('requests.cancelRequest'), t('requests.cancelNamed', { name }));
    }
    return (
      <>
        {button('decline', t('requests.decline'), t('requests.declineNamed', { name }))}
        {button('approve', t('requests.approve'), t('requests.approveNamed', { name }))}
      </>
    );
  }

  function decidedStatus({ id }: MediaRequestDto) {
    const status = decided.get(id)?.status;
    if (status === undefined) return undefined;
    return status === 'approved'
      ? { text: t('requests.status.approved'), tone: 'good' as const }
      : { text: t('requests.status.declined') };
  }

  const heading = <h1 className={PAGE_HEADING_CLASS}>{t('requests.title')}</h1>;
  const lists = [pending, approved, watchable];
  const failed = lists.filter(({ data, isError }) => isError && data === undefined);
  const isLoading = lists.every(({ data }) => !data) && failed.length === 0;
  const isEmpty =
    failed.length === 0 &&
    lists.every(({ isPending }) => !isPending) &&
    waiting.length + onTheWay.length + ready.length === 0 &&
    !watchable.hasNextPage;

  if (isLoading || isEmpty) {
    return (
      <div className="space-y-6 pt-6">
        {heading}
        {isLoading ? (
          <LoadingState>{t('requests.loading')}</LoadingState>
        ) : (
          <EmptyState
            action={
              hasDiscover && (
                <Link to={DISCOVER_PATH} className={buttonClass('accent')}>
                  {t('discover.title')}
                </Link>
              )
            }
          >
            {t('requests.empty')}
          </EmptyState>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-11 pt-6">
      {heading}
      {failed.length > 0 && (
        <ErrorState
          onRetry={() => failed.forEach(({ refetch }) => void refetch())}
          isRetrying={failed.some(({ isFetching }) => isFetching)}
        >
          {t('requests.error')}
        </ErrorState>
      )}
      {pending.data && (
        <section className="space-y-3">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-3">
            <h2 ref={waitingHeadingRef} tabIndex={-1} className={`${SECTION_HEADING_CLASS} outline-none`}>
              {open.length > 0
                ? t('requests.waiting', { count: open.length })
                : t('requests.noneWaiting')}
            </h2>
            {isAdmin && (open.length > 1 || isApprovingAll) && (
              <Button
                variant="accent"
                aria-disabled={isApprovingAll}
                onClick={isApprovingAll ? undefined : (event) => void decideAll(event)}
              >
                {isApprovingAll ? t('requests.approving') : t('requests.approveAll')}
              </Button>
            )}
          </div>
          {waiting.length > 0 && (
            <RowList>
              {waiting.map((request) => (
                <RequestRow
                  key={request.id}
                  request={request}
                  status={decidedStatus(request)}
                  dimmed={decided.get(request.id)?.status === 'declined'}
                  error={errors.get(request.id)}
                  actions={buttons(request)}
                />
              ))}
            </RowList>
          )}
        </section>
      )}
      {onTheWay.length > 0 && (
        <Group title={t('requests.onTheWay')}>
          {onTheWay.map((request) => (
            <RequestRow
              key={request.id}
              request={request}
              status={{ text: waitingForText(t, request) }}
              dimmed
            />
          ))}
        </Group>
      )}
      {ready.length > 0 && (
        <Group title={t('requests.ready')}>
          {ready.map((request) => (
            <ReadyRow key={request.id} request={request} />
          ))}
        </Group>
      )}
      {watchable.isFetchNextPageError ? (
        <ErrorState
          onRetry={() => void watchable.fetchNextPage()}
          isRetrying={watchable.isFetchingNextPage}
        >
          {t('requests.moreError')}
        </ErrorState>
      ) : (
        watchable.hasNextPage && (
          <Button
            aria-disabled={watchable.isFetchingNextPage}
            onClick={watchable.isFetchingNextPage ? undefined : () => void watchable.fetchNextPage()}
          >
            {watchable.isFetchingNextPage ? t('requests.loading') : t('requests.showOlder')}
          </Button>
        )
      )}
    </div>
  );
}
