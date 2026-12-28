import { Link, useLocation } from 'react-router-dom';
import { BackIcon } from './icons';

/** For a link from a list to a page of one of its items: remembers the list's search and page. */
export function useListState(): { listSearch: string } {
  return { listSearch: useLocation().search };
}

/** The way back: to the list as it was left, or to its start when opened directly. */
export function BackToList({
  to,
  label,
  children,
}: {
  to: string;
  /** For screen readers, which also meet the list's name in the navigation: "Back to Music". */
  label: string;
  /** The name of the list. */
  children: string;
}) {
  const { state } = useLocation() as { state: { listSearch?: unknown } | null };
  const search = typeof state?.listSearch === 'string' ? state.listSearch : '';
  return (
    <Link
      to={{ pathname: to, search }}
      aria-label={label}
      className="-ml-1.5 inline-flex min-h-11 items-center gap-2 rounded-md pr-3 font-semibold text-ink-soft hover:text-ink"
    >
      <BackIcon />
      {children}
    </Link>
  );
}
