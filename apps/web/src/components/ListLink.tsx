import { Link, useLocation, type LinkProps } from 'react-router-dom';

/** Link from a list to one of its items that remembers the list's search and page. */
export function ListLink(props: LinkProps) {
  const { search } = useLocation();
  return <Link {...props} state={{ listSearch: search }} />;
}

/** The way back: to the list as it was left, or to its start when opened directly. */
export function BackToList({ to, children }: { to: string; children: string }) {
  const { state } = useLocation() as { state: { listSearch?: unknown } | null };
  const search = typeof state?.listSearch === 'string' ? state.listSearch : '';
  return (
    <Link
      to={{ pathname: to, search }}
      className="inline-block text-sm text-zinc-400 transition hover:text-zinc-200"
    >
      ← {children}
    </Link>
  );
}
