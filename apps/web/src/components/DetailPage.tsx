import type { ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { ErrorMessage } from './Message';

/** What a detail page shows until its item has loaded, or when it can't. */
export function DetailStatus({
  query,
  noun,
}: {
  query: { isError: boolean; isLoading: boolean; error: unknown };
  /** What the page is about, in lower case: "movie". */
  noun: string;
}) {
  return (
    <>
      {query.isError && (
        <ErrorMessage>
          {query.error instanceof ApiError && query.error.status === 404
            ? `${noun.charAt(0).toUpperCase()}${noun.slice(1)} not found.`
            : `Could not load the ${noun}.`}
        </ErrorMessage>
      )}
      {query.isLoading && <p className="text-sm text-zinc-500">Loading {noun}…</p>}
    </>
  );
}

/**
 * The card at the top of a detail page: artwork, title with its badges, and
 * whatever the page has to say and offer below them. Artwork dims when the
 * item isn't monitored, as on the library grids.
 */
export function DetailHeader({
  artwork,
  title,
  badges,
  monitored,
  children,
}: {
  artwork: ReactNode;
  title: string;
  badges: ReactNode;
  monitored: boolean;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
      <div className="flex flex-col gap-6 sm:flex-row">
        <div
          className={`w-40 shrink-0 overflow-hidden rounded-lg border border-zinc-800 ${
            monitored ? '' : 'opacity-60'
          }`}
        >
          {artwork}
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight wrap-anywhere">{title}</h1>
            {badges}
          </div>
          {children}
        </div>
      </div>
    </section>
  );
}
