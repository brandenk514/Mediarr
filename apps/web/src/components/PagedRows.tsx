import { useEffect, useRef, type ReactNode } from 'react';
import type { PagedList } from '../lib/paged-list';
import { ErrorMessage } from './Message';

const pagerButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 aria-disabled:opacity-40 aria-disabled:hover:bg-transparent';

/**
 * A list's rows with its pager, or the message that stands in for them.
 * `name` tells the pager apart from another one on the same view.
 */
export function PagedRows<T>({
  list,
  name,
  error,
  loading,
  empty,
  children,
}: {
  list: PagedList<T>;
  name: string;
  error: string;
  loading: string;
  empty: string;
  children: (rows: T[]) => ReactNode;
}) {
  const { rows, total, q, page, pages, setPage, isStale } = list;
  const topRef = useRef<HTMLDivElement>(null);

  // The list can shrink under a page number: rows get imported or deleted.
  const isPastEnd = !isStale && total !== undefined && page > pages;
  useEffect(() => {
    if (isPastEnd) setPage(pages, { replace: true });
  }, [isPastEnd, pages, setPage]);

  if (list.isError) return <ErrorMessage>{error}</ErrorMessage>;
  if (rows === undefined || isPastEnd) return <p className="text-sm text-zinc-500">{loading}</p>;
  if (total === 0) {
    return (
      <p role="status" className="text-sm text-zinc-500">
        {q === '' ? empty : `Nothing matches “${q}”.`}
      </p>
    );
  }

  function goTo(next: number) {
    if (next < 1 || next > pages) return;
    setPage(next);
    topRef.current?.scrollIntoView?.();
  }

  return (
    <div ref={topRef} aria-busy={isStale} className="scroll-mt-20 space-y-4">
      <div className={isStale ? 'opacity-60' : undefined}>{children(rows)}</div>
      {pages > 1 && (
        // aria-disabled, not disabled: reaching the last page must not drop
        // the keyboard focus from the button that led there.
        <nav aria-label={`${name} pages`} className="flex items-center gap-3">
          <button
            type="button"
            aria-disabled={page === 1}
            onClick={() => goTo(page - 1)}
            className={pagerButtonClass}
          >
            Previous
          </button>
          <span role="status" className="text-sm text-zinc-400">
            Page {page} of {pages}
          </span>
          <button
            type="button"
            aria-disabled={page === pages}
            onClick={() => goTo(page + 1)}
            className={pagerButtonClass}
          >
            Next
          </button>
        </nav>
      )}
    </div>
  );
}
