import { useEffect, useRef } from 'react';
import { matchPath, useLocation, useNavigate, type Location } from 'react-router-dom';
import { seasonAddress, titleAddress, type MediaKind } from './titles';

/**
 * The video player (#608) has an address of its own and lies over whatever it
 * was opened from, a page or a title's pop-up. As with pop-ups, that travels in
 * the history entry, so Back and a reload find it again.
 */

export type WatchedTitle =
  | { type: 'movie'; id: string }
  | { type: 'episode'; id: string; seriesId: string; seasonNumber: number };

/** What Play starts of a title; null for a kind without a video, or a series without an episode. */
export function watchedTitle(
  kind: MediaKind,
  id: string,
  episode: { id: string; seasonNumber: number } | null,
): WatchedTitle | null {
  if (kind === 'movie') return { type: 'movie', id };
  if (kind !== 'series' || episode === null) return null;
  return { type: 'episode', id: episode.id, seriesId: id, seasonNumber: episode.seasonNumber };
}

const MOVIE_PATH = '/watch/movie/:id';
const EPISODE_PATH = '/watch/series/:seriesId/:season/:id';

export function watchAddress(title: WatchedTitle): string {
  return title.type === 'movie'
    ? `/watch/movie/${title.id}`
    : `/watch/series/${title.seriesId}/${title.seasonNumber}/${title.id}`;
}

export interface WatchState {
  below: Location;
}

function titleAt(pathname: string): WatchedTitle | null {
  const movie = matchPath(MOVIE_PATH, pathname)?.params;
  if (movie?.id !== undefined) return { type: 'movie', id: movie.id };
  const { seriesId, season = '', id } = matchPath(EPISODE_PATH, pathname)?.params ?? {};
  if (seriesId === undefined || id === undefined || !/^\d{1,6}$/.test(season)) return null;
  return { type: 'episode', id, seriesId, seasonNumber: Number(season) };
}

/** The same for all episodes of a series: the player stays, and with it full screen and speed. */
export function playerKey(title: WatchedTitle): string {
  return title.type === 'episode' ? title.seriesId : title.id;
}

/** What plays at this address and what lies below; null when it is no player's. */
export function watchAt({
  pathname,
  state,
}: Location): { title: WatchedTitle; below: Location; hasBack: boolean } | null {
  const title = titleAt(pathname);
  if (title === null) return null;
  const stored = (state as Partial<WatchState> | null)?.below;
  if (stored) return { title, below: stored, hasBack: true };
  // Opened directly: over the title itself.
  const address =
    title.type === 'movie'
      ? titleAddress('movie', title.id)
      : seasonAddress(title.seriesId, title.seasonNumber);
  const [path = '', search] = address.split('?');
  return {
    title,
    below: {
      pathname: path,
      search: search === undefined ? '' : `?${search}`,
      hash: '',
      state: null,
      key: 'below-player',
    },
    hasBack: false,
  };
}

/** Closes the player at the current address, back to what lies below it. */
export function useCloseWatch(): () => void {
  const location = useLocation();
  const navigate = useNavigate();
  const isClosing = useRef(false);
  useEffect(() => {
    isClosing.current = false;
  }, [location.key]);
  return () => {
    const current = watchAt(location);
    // Going back takes a moment; a second Escape must not go back further.
    if (current === null || isClosing.current) return;
    isClosing.current = true;
    if (current.hasBack) void navigate(-1);
    else void navigate(current.below, { replace: true });
  };
}

/**
 * Goes on with another episode in the same player. It takes the place of the one
 * before, so that Back leads out of the player and not through every episode.
 */
export function useSwitchEpisode(): (episode: { id: string; seriesId: string; seasonNumber: number }) => void {
  const { state } = useLocation();
  const navigate = useNavigate();
  return (episode) =>
    void navigate(watchAddress({ type: 'episode', ...episode }), { replace: true, state });
}
