import type { ReactNode } from 'react';
import { secondaryButtonClass } from '../lib/button-classes';
import { posterInitial } from '../lib/media-helpers';
import type { TmdbHit, TmdbMatch } from '../lib/tmdb-match';
import { ErrorMessage } from './Message';

/** Opens and closes the panel; sits with the page's other admin controls. */
export function TmdbMatchButton<Hit extends TmdbHit>({ match }: { match: TmdbMatch<Hit> }) {
  return (
    <button type="button" onClick={match.toggle} className={secondaryButtonClass}>
      {match.mode !== null
        ? 'Close'
        : match.tmdbId === null
          ? 'Identify on TMDB'
          : 'Replace match'}
    </button>
  );
}

/** Finds the right TMDB entry for an item and attaches it, or replaces a wrong one. */
export function TmdbMatchPanel<Hit extends TmdbHit>({
  match,
  intro,
  placeholder,
  errorText,
  hitDate,
  confirmLabel,
  confirmNote,
}: {
  match: TmdbMatch<Hit>;
  /** What each mode does, in the module's words. */
  intro: { identify: ReactNode; replace: ReactNode };
  placeholder: string;
  errorText: (error: unknown) => string;
  /** The line under a hit's title, usually its year. */
  hitDate: (hit: Hit) => string;
  confirmLabel: (currentTmdbId: number, hit: Hit) => string;
  /** What else a replacement changes, when it changes more than the match. */
  confirmNote?: string;
}) {
  const { mode, pending, search, identify } = match;
  if (mode === null) {
    return null;
  }
  return (
    <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
      <div>
        <h2 className="text-lg font-semibold">
          {mode === 'replace' ? 'Replace match' : 'Identify on TMDB'}
        </h2>
        <p className="text-sm text-zinc-500">{mode === 'replace' ? intro.replace : intro.identify}</p>
      </div>

      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          match.submitSearch();
        }}
      >
        <input
          aria-label="TMDB search query"
          value={match.query}
          onChange={(event) => match.setQuery(event.target.value)}
          placeholder={placeholder}
          className="w-full max-w-sm rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-indigo-500"
        />
        <button
          type="submit"
          disabled={match.query.trim() === '' || search.isPending}
          className={secondaryButtonClass}
        >
          Search
        </button>
      </form>

      {search.isError && <ErrorMessage>{errorText(search.error)}</ErrorMessage>}
      {identify.isError && <ErrorMessage>{errorText(identify.error)}</ErrorMessage>}
      {mode === 'replace' && match.tmdbId !== null && pending !== null && (
        <div className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
          <p className="text-sm text-zinc-300">{confirmLabel(match.tmdbId, pending)}</p>
          {confirmNote !== undefined && <p className="text-sm text-zinc-500">{confirmNote}</p>}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={identify.isPending}
              onClick={() => match.confirm(pending)}
              className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-1.5 text-sm text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
            >
              Confirm replacement
            </button>
            <button type="button" onClick={match.cancel} className={secondaryButtonClass}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {search.data !== undefined && search.data.length === 0 && (
        <p className="text-sm text-zinc-500">No matches — try a different spelling.</p>
      )}
      {search.data !== undefined && search.data.length > 0 && (
        <ul className="divide-y divide-zinc-800">
          {search.data.map((hit) => (
            <li key={hit.tmdbId} className="flex items-center gap-3 py-2.5">
              {hit.posterUrl === null ? (
                <div
                  className="flex aspect-[2/3] w-10 shrink-0 items-center justify-center rounded border border-zinc-800 bg-zinc-800/60 text-sm font-bold text-zinc-600"
                  aria-hidden="true"
                >
                  {posterInitial(hit.title)}
                </div>
              ) : (
                <img
                  src={hit.posterUrl}
                  alt=""
                  loading="lazy"
                  className="aspect-[2/3] w-10 shrink-0 rounded border border-zinc-800 object-cover"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-zinc-200">{hit.title}</p>
                <p className="text-xs text-zinc-500">{hitDate(hit)}</p>
              </div>
              <button
                type="button"
                disabled={identify.isPending}
                onClick={() => match.choose(hit)}
                className={secondaryButtonClass}
              >
                {mode === 'replace' ? 'Replace' : 'Identify'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
