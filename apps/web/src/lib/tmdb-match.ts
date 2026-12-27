import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { IDENTIFY_PARAM } from './titles';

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
  title,
  tmdbId,
  search,
  identify,
  onStart,
  onIdentified,
}: {
  /** What the search starts with. */
  title: string;
  tmdbId: number | null;
  search: (query: string) => Promise<Hit[]>;
  identify: (tmdbId: number, mode: 'identify' | 'replace') => Promise<Result>;
  /** Fires on every new step, so the page can clear its old messages. */
  onStart: () => void;
  onIdentified: (result: Result, mode: 'identify' | 'replace') => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [params] = useSearchParams();
  // A link can lead straight here, for a title that still needs its match.
  const [startsOpen] = useState(tmdbId === null && params.has(IDENTIFY_PARAM));
  const [mode, setMode] = useState<'identify' | 'replace' | null>(startsOpen ? 'identify' : null);
  const [pending, setPending] = useState<Hit | null>(null);
  const [query, setQuery] = useState(title);

  // The panel lies below the artwork, out of sight on most screens.
  useEffect(() => {
    if (!startsOpen) return;
    // After the pop-up has opened and focused its first control.
    const timer = setTimeout(() => {
      panelRef.current?.querySelector('input')?.focus({ preventScroll: true });
      panelRef.current?.scrollIntoView?.({ block: 'center' });
    });
    return () => clearTimeout(timer);
  }, [startsOpen]);

  const searchMutation = useMutation({ mutationFn: (q: string) => search(q) });

  const identifyMutation = useMutation({
    mutationFn: (target: { tmdbId: number; mode: 'identify' | 'replace' }) =>
      identify(target.tmdbId, target.mode),
    onSuccess: (result, target) => {
      // The panel closes by itself; a focus that was in it goes to its button.
      if (panelRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
      setMode(null);
      setPending(null);
      searchMutation.reset();
      onIdentified(result, target.mode);
    },
    // No onError here on purpose: the panel shows this mutation's error, and
    // mirroring it below the controls would double every message.
  });

  return {
    buttonRef,
    panelRef,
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
    submitSearch(text: string) {
      // New results invalidate a pending confirmation, and an old failure.
      setPending(null);
      identifyMutation.reset();
      searchMutation.mutate(text);
    },
    /** Identifies straight away; a replacement waits for `confirm`. */
    choose(hit: Hit) {
      onStart();
      if (mode === 'replace') {
        identifyMutation.reset();
        setPending(hit);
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
