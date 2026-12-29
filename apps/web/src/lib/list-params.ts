import { useSearchParams } from 'react-router-dom';

/**
 * The view, search text and page of a list live in the URL (#395), so a
 * reload, a bookmark or the Back button brings the same rows back.
 */

/** The longest search the API takes. */
export const SEARCH_MAX_LENGTH = 200;

/** How long typing has to rest before a search starts. */
export const TYPING_PAUSE_MS = 300;

/** The value that means "every media type"; it stays out of the URL. */
export const ALL_MEDIA = 'all';

/**
 * The media switch of the Statistics page (#264), in the URL (#395's
 * posture): a reload, a bookmark or the Back button brings the same view
 * back. The default stays out of the URL, like a list's first view.
 */
export function useMediaParam(): [string, (media: string) => void] {
  const [params, setParams] = useSearchParams();
  return [
    params.get('media') ?? ALL_MEDIA,
    (next) => setParams(next === ALL_MEDIA ? {} : { media: next }),
  ];
}

/** Which of a page's views is showing; the first is the default and stays out of the URL. */
export function useViewParam<T extends string>(views: readonly [T, ...T[]]): [T, (view: T) => void] {
  const [params, setParams] = useSearchParams();
  const view = views.find((name) => name === params.get('view')) ?? views[0];
  // Another view is another list: the search and page do not carry over.
  return [view, (next) => setParams(next === views[0] ? {} : { view: next })];
}

/** The pages of the lists that a search covers. */
const PAGE_PARAMS = ['page', 'upgradePage'] as const;
export type PageParam = (typeof PAGE_PARAMS)[number];

export function useSearchParam(): [string, (q: string) => void] {
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim().slice(0, SEARCH_MAX_LENGTH);
  return [
    q,
    (next) =>
      // Replaced, not pushed: Back should leave the search, not untype it.
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          // Another search is another list, which starts at its first page.
          for (const name of PAGE_PARAMS) updated.delete(name);
          if (next === '') updated.delete('q');
          else updated.set('q', next);
          return updated;
        },
        { replace: true },
      ),
  ];
}

/** `name` tells apart two lists that page separately on one view. */
export function usePageParam(
  name: PageParam,
): [number, (page: number, options?: { replace: boolean }) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get(name) ?? '';
  const page = /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : 1;
  return [
    page,
    (next, options) =>
      setParams((current) => {
        const updated = new URLSearchParams(current);
        if (next === 1) updated.delete(name);
        else updated.set(name, String(next));
        return updated;
      }, options),
  ];
}
