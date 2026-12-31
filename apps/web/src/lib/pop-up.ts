import { createContext, useContext, useEffect, useRef } from 'react';
import { matchPath, parsePath, useLocation, useNavigate, type Location } from 'react-router-dom';

/**
 * Titles open in a pop-up over the page they were opened from (#589), and
 * still have an address of their own. The page below travels in the history
 * entry, so Back, Forward and a reload bring the same page back under it.
 */

/** The addresses that open as a pop-up, and the page below one opened directly. */
const LIBRARY_BELOW: Record<string, string> = {
  '/discover/movie/:id': '/discover',
  '/discover/series/:id': '/discover',
  // Discover itself has no albums or books to show below them.
  '/discover/album/:id': '/music',
  '/discover/book/:id': '/books',
  '/movies/:id': '/movies',
  '/tv/series/:id': '/tv',
  '/music/albums/:id': '/music',
  '/books/books/:id': '/books',
};

interface PopUpState {
  /** The page below the pop-up. */
  page: Location;
  /** How far back that page is; undefined when the pop-up was opened directly. */
  steps?: number;
}

function libraryBelow(pathname: string): string | undefined {
  return Object.entries(LIBRARY_BELOW).find(([path]) => matchPath(path, pathname))?.[1];
}

/** What lies below the pop-up at this address; null when the address is a page. */
export function popUpAt({ pathname, state }: Location): PopUpState | null {
  const library = libraryBelow(pathname);
  if (library === undefined) return null;
  const stored = state as Partial<PopUpState> | null;
  if (stored?.page) return { page: stored.page, steps: stored.steps };
  return { page: { pathname: library, search: '', hash: '', state: null, key: 'library' } };
}

/** The history state for a link to a title; undefined when that title has a page. */
export function usePopUpLinkState(to: string): PopUpState | undefined {
  const location = useLocation();
  if (libraryBelow(parsePath(to).pathname ?? '') === undefined) return undefined;
  const current = popUpAt(location);
  if (current === null) return { page: location, steps: 1 };
  // One title opens another: closing that one leaves both.
  return { page: current.page, steps: current.steps && current.steps + 1 };
}

/** Closes the pop-up at the current address, back to the page below it. */
export function useClosePopUp(): () => void {
  const location = useLocation();
  const navigate = useNavigate();
  const isClosing = useRef(false);
  // The way back can lead to the same title again, which must close as well.
  useEffect(() => {
    isClosing.current = false;
  }, [location.key]);
  // With Back, the address changes a moment before the page does. What closes
  // the pop-up in between must not go back further either. Back from the player
  // leads to the pop-up, which was there all along and can close again.
  const { pathname } = location;
  useEffect(() => {
    const onMove = () => {
      isClosing.current = window.location.pathname !== pathname;
    };
    window.addEventListener('popstate', onMove);
    return () => window.removeEventListener('popstate', onMove);
  }, [pathname]);
  return () => {
    const current = popUpAt(location);
    // Going back takes a moment; a second Escape must not go back further.
    if (current === null || isClosing.current) return;
    isClosing.current = true;
    if (current.steps) void navigate(-current.steps);
    else void navigate(current.page, { replace: true });
  };
}

/**
 * Whether a pop-up lies over this page. Until it closes, the page must leave
 * the address and the tab's title alone: they belong to the pop-up.
 */
export const CoveredContext = createContext(false);
export const useIsCovered = () => useContext(CoveredContext);

/**
 * Whether a link led to the current address, and not Back, Forward or a reload.
 * Pages can't ask the router: inside `<Routes location>` it always says "POP".
 */
export const NewEntryContext = createContext(false);
export const useIsNewEntry = () => useContext(NewEntryContext);
