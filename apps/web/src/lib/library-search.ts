import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SEARCH_MAX_LENGTH, TYPING_PAUSE_MS } from './list-params';
import { useIsCovered } from './pop-up';

export const SEARCH_PATH = '/search';

/** The search text in the address of the results page; blank on every other page. */
export function useLibraryQuery(): string {
  const { pathname, search } = useLocation();
  if (pathname !== SEARCH_PATH) return '';
  return (new URLSearchParams(search).get('q') ?? '').trim().slice(0, SEARCH_MAX_LENGTH);
}

/**
 * The text in the top bar's search (#588). Once typing pauses, the results
 * page takes the place of the current page; without text, that page returns.
 */
export function useLibrarySearch() {
  const query = useLibraryQuery();
  const location = useLocation();
  const navigate = useNavigate();
  const isCovered = useIsCovered();
  const [text, setText] = useState(query);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastSent = useRef(query);
  /** The search our own navigation is about to bring; null when none is under way. */
  const expected = useRef<string | null>(null);
  // The pause outlasts renders, so what runs after it reads the address here.
  const current = useRef(location);
  useEffect(() => {
    current.current = location;
  });

  // Links, Back and Forward change the page or open a title over it, which
  // also ends a pause. Our own navigation must not undo what was typed since.
  useEffect(() => {
    if (expected.current === query) {
      expected.current = null;
      return;
    }
    expected.current = null;
    clearTimeout(timer.current);
    lastSent.current = query;
    setText(query);
  }, [location.pathname, query, isCovered]);

  useEffect(() => () => clearTimeout(timer.current), []);

  function send(value: string) {
    clearTimeout(timer.current);
    if (value === lastSent.current) return;
    lastSent.current = value;
    expected.current = value;
    const { pathname, state } = current.current as { pathname: string; state: unknown };
    if (value === '') {
      // Opened from a link, the results have no page of ours behind them.
      if ((state as { overPage?: boolean } | null)?.overPage) void navigate(-1);
      else void navigate('/', { replace: true });
      return;
    }
    const to = { pathname: SEARCH_PATH, search: `?${new URLSearchParams({ q: value })}` };
    // One entry per search: Back should leave it, not untype it.
    if (pathname === SEARCH_PATH) void navigate(to, { replace: true, state });
    else void navigate(to, { state: { overPage: true } });
  }

  return {
    text,
    change(value: string) {
      setText(value);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => send(value.trim()), TYPING_PAUSE_MS);
    },
    /** Searches without waiting for the pause. */
    submit: () => send(text.trim()),
  };
}
