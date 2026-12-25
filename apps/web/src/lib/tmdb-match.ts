import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';

/** What the panel needs from a TMDB search hit; each module's has more. */
export interface TmdbHit {
  tmdbId: number;
  title: string;
  posterUrl: string | null;
}

/**
 * The state of the manual TMDB match on a detail page (#38, #123, #132). It
 * is kept by the page, not the panel, so closing the panel keeps the search.
 *
 * `identify` attaches a provider id to an item that has none; `replace` swaps
 * an existing match and asks for confirmation first.
 */
export function useTmdbMatch<Hit extends TmdbHit, Result>({
  tmdbId,
  search,
  identify,
  onStart,
  onIdentified,
}: {
  tmdbId: number | null;
  search: (query: string) => Promise<Hit[]>;
  identify: (tmdbId: number, mode: 'identify' | 'replace') => Promise<Result>;
  /** Fires on every new step, so the page can clear its old messages. */
  onStart: () => void;
  onIdentified: (result: Result) => void;
}) {
  const [mode, setMode] = useState<'identify' | 'replace' | null>(null);
  const [pending, setPending] = useState<Hit | null>(null);
  const [query, setQuery] = useState('');

  const searchMutation = useMutation({ mutationFn: (q: string) => search(q) });

  const identifyMutation = useMutation({
    mutationFn: (target: { tmdbId: number; mode: 'identify' | 'replace' }) =>
      identify(target.tmdbId, target.mode),
    onSuccess: (result) => {
      setMode(null);
      setPending(null);
      searchMutation.reset();
      onIdentified(result);
    },
    // No onError here on purpose: the panel shows this mutation's error, and
    // mirroring it into the page header would double every message.
  });

  return {
    tmdbId,
    mode,
    /** The replacement waiting for confirmation. */
    pending,
    query,
    setQuery,
    search: searchMutation,
    identify: identifyMutation,
    toggle() {
      onStart();
      setPending(null);
      const next = tmdbId === null ? 'identify' : 'replace';
      setMode((current) => (current === next ? null : next));
    },
    submitSearch() {
      const trimmed = query.trim();
      if (trimmed !== '') {
        // New results invalidate a pending confirmation.
        setPending(null);
        searchMutation.mutate(trimmed);
      }
    },
    /** Identifies straight away; a replacement waits for `confirm`. */
    choose(hit: Hit) {
      onStart();
      if (mode === 'replace') {
        setPending(pending?.tmdbId === hit.tmdbId ? null : hit);
      } else {
        identifyMutation.mutate({ tmdbId: hit.tmdbId, mode: 'identify' });
      }
    },
    confirm(hit: Hit) {
      onStart();
      identifyMutation.mutate({ tmdbId: hit.tmdbId, mode: 'replace' });
    },
    cancel() {
      setPending(null);
    },
  };
}

export type TmdbMatch<Hit extends TmdbHit> = ReturnType<typeof useTmdbMatch<Hit, unknown>>;
