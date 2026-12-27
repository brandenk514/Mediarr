import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PagedList } from '../lib/paged-list';
import { useIsCovered } from '../lib/pop-up';
import { Pager } from './Pager';
import { EmptyState, ErrorState, LoadingState } from './states';

/**
 * A list's rows with its pager, or the message that stands in for them.
 */
export function PagedRows<T>({
  list,
  pagerLabel,
  error,
  loading,
  empty,
  children,
}: {
  list: PagedList<T>;
  /** Tells the pager apart from another one on the same view: "Missing pages". */
  pagerLabel: string;
  error: string;
  loading: string;
  empty: string;
  children: (rows: T[]) => ReactNode;
}) {
  const { t } = useTranslation();
  const { rows, total, q, page, pages, setPage, isStale } = list;
  const topRef = useRef<HTMLDivElement>(null);
  const isCovered = useIsCovered();

  // The list can shrink under a page number: rows get imported or deleted.
  const isPastEnd = !isStale && total !== undefined && page > pages;
  useEffect(() => {
    if (isPastEnd && !isCovered) setPage(pages, { replace: true });
  }, [isPastEnd, isCovered, pages, setPage]);

  if (list.isError) {
    return (
      <ErrorState onRetry={list.retry} isRetrying={list.isRetrying}>
        {error}
      </ErrorState>
    );
  }
  if (rows === undefined || isPastEnd) return <LoadingState>{loading}</LoadingState>;
  if (total === 0) {
    return <EmptyState>{q === '' ? empty : t('list.nothingMatches', { query: q })}</EmptyState>;
  }

  function goTo(next: number) {
    setPage(next);
    topRef.current?.scrollIntoView?.();
  }

  return (
    <div ref={topRef} aria-busy={isStale} className="scroll-mt-20 space-y-4">
      <div className={isStale ? 'opacity-60' : undefined}>{children(rows)}</div>
      {pages > 1 && (
        <Pager label={pagerLabel} page={page} pages={pages} onChange={goTo} />
      )}
    </div>
  );
}
