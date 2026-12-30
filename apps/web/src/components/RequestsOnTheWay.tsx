import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { MediaRequestDto } from '@mediarr/shared';
import { useShownTypes } from '../lib/discover';
import {
  isOnTheWay,
  requestAddress,
  requestKind,
  REQUESTS_PATH,
  useNewestApproved,
  usePendingRequests,
} from '../lib/requests';
import { PosterTile } from './PosterTile';
import { TileRow } from './TileRow';

const MAX_TILES = 20;

/** What an approved or pending request waits for. */
export function waitingForText(t: TFunction, { status, libraryStatus }: MediaRequestDto): string {
  if (status === 'pending') return t('requests.status.waiting');
  return libraryStatus === 'not_released'
    ? t('requests.status.notReleased')
    : t('requests.status.noFile');
}

/**
 * "Requests on the way" on Home (#344): what is approved or waits for that.
 * Takes no space without any, nor when they can't be loaded: Requests says why.
 */
export function RequestsOnTheWay() {
  const { t } = useTranslation();
  const hasDiscover = useShownTypes()?.length !== 0;
  const pending = usePendingRequests();
  const approved = useNewestApproved();
  // Together: what comes later goes in front, and would leave the row scrolled away from its start.
  if (pending.isPending || approved.isPending) return null;
  const requests = [
    ...(approved.data?.requests ?? []).filter(isOnTheWay),
    ...(pending.data?.requests ?? []),
  ].slice(0, MAX_TILES);
  if (requests.length === 0) return null;
  return (
    <TileRow
      title={t('home.requests.title')}
      shape="wide"
      more={
        <Link
          to={REQUESTS_PATH}
          aria-label={t('discover.seeAllOf', { row: t('home.requests.title') })}
          className="inline-flex min-h-11 items-center rounded-md text-[15px] font-semibold text-accent-ink hover:underline"
        >
          {t('discover.seeAll')}
        </Link>
      }
    >
      {requests.map((request) => (
        <PosterTile
          key={request.id}
          kind={requestKind(request)}
          shape="wide"
          title={request.title}
          artwork={null}
          poster={request.posterUrl}
          to={requestAddress(request, hasDiscover) ?? REQUESTS_PATH}
          caption={waitingForText(t, request)}
          dimmed
        />
      ))}
    </TileRow>
  );
}
