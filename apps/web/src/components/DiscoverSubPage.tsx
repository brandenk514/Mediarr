import { useLayoutEffect, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../lib/api';
import { DISCOVER_PATH, isUnconfigured, useShownKinds, type DiscoverType } from '../lib/discover';
import { usePageTitle } from '../lib/page-title';
import { useIsNewEntry } from '../lib/pop-up';
import NotFound from '../pages/NotFound';
import { BackToList } from './ListLink';
import { EmptyState, ErrorState, LoadingState } from './states';
import { TmdbNotice } from './TmdbNotice';
import { WorksNotice } from './WorksNotice';

interface SubPageProps<T> {
  /** Hidden along with this type; without one, only along with Discover. */
  type?: DiscoverType;
  /** What the browser's tab is called: a general name until it has loaded. */
  title: string;
  query: Pick<UseQueryResult<T>, 'data' | 'error' | 'isFetching' | 'refetch'>;
  loadingText: string;
  errorText: string;
  children: (data: T) => ReactNode;
}

/** Up: albums and books are in no list of Discover, but among those of the library. */
function BackLink({ type }: { type: DiscoverType | undefined }) {
  const { t } = useTranslation();
  switch (type) {
    case 'album':
      return (
        <BackToList to="/music" label={t('artist.back')}>
          {t('music.title')}
        </BackToList>
      );
    case 'book':
      return (
        <BackToList to="/books" label={t('author.back')}>
          {t('books.title')}
        </BackToList>
      );
    default:
      return (
        <BackToList to={DISCOVER_PATH} label={t('discover.browse.back')}>
          {t('discover.title')}
        </BackToList>
      );
  }
}

function Content<T>({ type, title, query, loadingText, errorText, children }: SubPageProps<T>) {
  const { t } = useTranslation();
  usePageTitle(title);

  // Opened from far down another page, it starts at its top. The browser
  // itself brings the way back to where it was.
  const isNewEntry = useIsNewEntry();
  useLayoutEffect(() => {
    if (isNewEntry) document.documentElement.scrollTop = 0;
    // Once: a title's pop-up over this page must not move it.
  }, []);

  function body(): ReactNode {
    if (query.data !== undefined) return children(query.data);
    if (isUnconfigured(query.error)) return <EmptyState>{t('discover.noKey')}</EmptyState>;
    return query.error ? (
      <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
        {errorText}
      </ErrorState>
    ) : (
      <LoadingState>{loadingText}</LoadingState>
    );
  }
  return (
    <div className="space-y-7 pt-2">
      <BackLink type={type} />
      {body()}
      {type === 'album' || type === 'book' ? <WorksNotice type={type} /> : <TmdbNotice />}
    </div>
  );
}

/**
 * A page below Discover about one thing at a provider (#524): someone, a
 * collection or the credits of a title, or an artist's albums (#616). Give it
 * what is in the address as its `key`.
 */
export function DiscoverSubPage<T>(props: SubPageProps<T>) {
  const { t } = useTranslation();
  const shown = useShownKinds();
  const { type } = props;
  const { error } = props.query;
  if (shown === undefined) return <LoadingState>{t('discover.loading')}</LoadingState>;
  const isHidden =
    type === undefined
      ? !shown.includes('movie') && !shown.includes('series')
      : !shown.includes(type);
  // The provider doesn't know it, or the address has no proper id.
  const isUnknown = error instanceof ApiError && (error.status === 404 || error.status === 400);
  return isHidden || isUnknown ? <NotFound /> : <Content {...props} />;
}

export const PAGE_HEADING_CLASS =
  'text-[clamp(2rem,3.4vw,3rem)] leading-[1.1] font-bold tracking-[-0.03em] wrap-anywhere';
export const SECTION_HEADING_CLASS =
  'text-[clamp(1.125rem,5vw,1.375rem)] leading-tight font-bold tracking-[-0.015em]';
