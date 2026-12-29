import { useLayoutEffect, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigationType } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { DISCOVER_PATH, isUnconfigured, useShownTypes, type VideoType } from '../lib/discover';
import { usePageTitle } from '../lib/page-title';
import NotFound from '../pages/NotFound';
import { BackToList } from './ListLink';
import { EmptyState, ErrorState, LoadingState } from './states';
import { TmdbNotice } from './TmdbNotice';

interface SubPageProps<T> {
  /** What the browser's tab is called: a general name until it has loaded. */
  title: string;
  query: Pick<UseQueryResult<T>, 'data' | 'error' | 'isFetching' | 'refetch'>;
  loadingText: string;
  errorText: string;
  children: (data: T) => ReactNode;
}

function Content<T>({ title, query, loadingText, errorText, children }: SubPageProps<T>) {
  const { t } = useTranslation();
  usePageTitle(title);

  // Opened from far down another page, it starts at its top. The browser
  // itself brings the way back to where it was.
  const isNewEntry = useNavigationType() !== 'POP';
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
      <BackToList to={DISCOVER_PATH} label={t('discover.browse.back')}>
        {t('discover.title')}
      </BackToList>
      {body()}
      <TmdbNotice />
    </div>
  );
}

/**
 * A page below Discover about one thing on TMDB (#524): someone, a collection
 * or the credits of a title. Give it what is in the address as its `key`.
 */
export function DiscoverSubPage<T>({
  type,
  ...content
}: SubPageProps<T> & {
  /** Hidden along with this type; without one, only along with Discover. */
  type?: VideoType;
}) {
  const { t } = useTranslation();
  const shown = useShownTypes();
  const { error } = content.query;
  if (shown === undefined) return <LoadingState>{t('discover.loading')}</LoadingState>;
  const isHidden = type === undefined ? shown.length === 0 : !shown.includes(type);
  // TMDB doesn't know it, or the address has no proper id.
  const isUnknown = error instanceof ApiError && (error.status === 404 || error.status === 400);
  return isHidden || isUnknown ? <NotFound /> : <Content {...content} />;
}

export const PAGE_HEADING_CLASS =
  'text-[clamp(2rem,3.4vw,3rem)] leading-[1.1] font-bold tracking-[-0.03em] wrap-anywhere';
export const SECTION_HEADING_CLASS =
  'text-[clamp(1.125rem,5vw,1.375rem)] leading-tight font-bold tracking-[-0.015em]';
