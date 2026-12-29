import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ListQuery } from '@mediarr/shared';
import { usePageParam, useSearchParam, type PageParam } from './list-params';

/** Fills the last row of a grid at 2, 3, 4, 5, 6 and 10 columns. */
export const GRID_PAGE_SIZE = 60;
export const ROWS_PAGE_SIZE = 50;

export interface PagedList<T> {
  /** Undefined until the first page has loaded. */
  rows: T[] | undefined;
  total: number | undefined;
  q: string;
  page: number;
  pages: number;
  setPage: (page: number, options?: { replace: boolean }) => void;
  /** The rows still belong to the previous search or page. */
  isStale: boolean;
  isError: boolean;
  retry: () => void;
  /** Loading again after an error. Only a list that had loaded before stays in error meanwhile. */
  isRetrying: boolean;
}

/** One page of a list, for the search and page in the URL (#395). */
export function usePagedList<T>({
  queryKey,
  load,
  pageSize,
  pageParam = 'page',
}: {
  queryKey: readonly string[];
  load: (query: ListQuery) => Promise<{ rows: T[]; total: number }>;
  pageSize: number;
  pageParam?: PageParam;
}): PagedList<T> {
  const [q] = useSearchParam();
  const [page, setPage] = usePageParam(pageParam);
  const query: ListQuery = {
    ...(q !== '' && { q }),
    limit: pageSize,
    offset: (page - 1) * pageSize,
  };
  const result = useQuery({
    queryKey: [...queryKey, query],
    queryFn: () => load(query),
    placeholderData: keepPreviousData,
  });
  const total = result.data?.total;
  return {
    rows: result.data?.rows,
    total,
    q,
    page,
    pages: Math.max(1, Math.ceil((total ?? 0) / pageSize)),
    setPage,
    isStale: result.isPlaceholderData,
    isError: result.isError,
    // Not cancelling: a second click must not start a slow request over.
    retry: () => void result.refetch({ cancelRefetch: false }),
    isRetrying: result.isError && result.isFetching,
  };
}
