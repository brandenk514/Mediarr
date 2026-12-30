import { useInfiniteQuery, useQuery, type QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useSearchParams } from 'react-router-dom';
import {
  DISCOVER_SEARCH_MAX_LENGTH,
  type DiscoverLibraryStatus,
  type DiscoverTitleDetailDto,
  type DiscoverTitleDto,
} from '@mediarr/shared';
import { api, ApiError } from './api';
import { dateText, utcDayKey } from './dates';
import { errorCode } from './error-text';
import { kindText, titleAddress } from './titles';

/** Discover (#342): titles from TMDB, whether they are in the library or not. */

/**
 * The types that Discover has. In full, not from the shared types: lint runs
 * before those are built, and would take `type="movie"` for text.
 */
export type VideoType = 'movie' | 'series';

export const DISCOVER_PATH = '/discover';

function browseParams({ type, genre, trending }: BrowseChoice): URLSearchParams {
  const params = new URLSearchParams({ type });
  if (genre !== undefined) params.set('genre', String(genre));
  if (trending) params.set('list', 'trending');
  return params;
}

/** The page with all titles of one kind. */
export function browseAddress(choice: BrowseChoice): string {
  return `${DISCOVER_PATH}/browse?${browseParams(choice)}`;
}

/** A title in the library has its own pop-up there. */
export function discoverAddress({
  type,
  tmdbId,
  libraryId,
}: Pick<DiscoverTitleDto, 'type' | 'tmdbId' | 'libraryId'>): string {
  return libraryId === null
    ? `${DISCOVER_PATH}/${type}/${tmdbId}`
    : titleAddress(type, libraryId);
}

/** The page of an actor or anyone else who worked on a title (#524). */
export function personAddress(tmdbId: number): string {
  return `${DISCOVER_PATH}/person/${tmdbId}`;
}

export function collectionAddress(tmdbId: number): string {
  return `${DISCOVER_PATH}/collection/${tmdbId}`;
}

/** The page with everyone who worked on a title, in the library or not. */
export function creditsAddress({ type, tmdbId }: Pick<DiscoverTitleDto, 'type' | 'tmdbId'>): string {
  return `${DISCOVER_PATH}/${type}/${tmdbId}/credits`;
}

/**
 * The server has no TMDB key, so trying again won't help. The status alone
 * doesn't tell: a proxy answers 503 as well, while the server restarts.
 */
export function isUnconfigured(error: unknown): boolean {
  return error instanceof ApiError && errorCode(error) === 'provider_not_configured';
}

function retry(failures: number, error: Error): boolean {
  return failures < 1 && !isUnconfigured(error) && !(error instanceof ApiError && error.status === 404);
}

/** The types that the hidden modules (#166) leave of Discover; undefined until it is known. */
export function useShownTypes(): VideoType[] | undefined {
  const { data, isError } = useQuery({
    queryKey: ['module-visibility'],
    queryFn: api.moduleVisibility,
  });
  // Like the navigation, which shows everything when it can't tell.
  if (!data) return isError ? ['movie', 'series'] : undefined;
  const types: VideoType[] = [];
  if (data.hidden.includes('discover')) return types;
  if (!data.hidden.includes('movies')) types.push('movie');
  if (!data.hidden.includes('tv')) types.push('series');
  return types;
}

/** Asks only once it is known that Discover has something to show. */
function useDiscoverQuery<T>(
  key: readonly unknown[],
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) {
  const shown = useShownTypes();
  return useQuery({
    queryKey: ['discover', ...key],
    queryFn: ({ signal }) => load(signal),
    enabled: enabled && shown !== undefined && shown.length > 0,
    retry,
  });
}

/**
 * After a title came into the library or left it, got another match or a file:
 * Discover, the requests (#344) and the watchlist (#533) say what the library has of a title.
 */
export async function refreshLibraryStatus(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['requests'] }),
    queryClient.invalidateQueries({ queryKey: ['discover'] }),
    queryClient.invalidateQueries({ queryKey: ['watchlist', 'list'] }),
  ]);
}

/** Movies and series together, without a type. */
export function useTrending(type?: VideoType) {
  return useDiscoverQuery(['trending', type], () => api.discoverTrending(type));
}

/** What comes out in the next months; movies and series together, without a type. */
export function useUpcoming(type?: VideoType) {
  return useDiscoverQuery(['upcoming', type], () => api.discoverUpcoming(type));
}

export function usePopular(type: VideoType, enabled = true) {
  return useDiscoverQuery(['popular', type], () => api.discoverBrowse(type), enabled);
}

export function useGenres() {
  return useDiscoverQuery(['genres'], () => api.discoverGenres());
}

export function useDiscoverSearch(query: string) {
  const q = query.slice(0, DISCOVER_SEARCH_MAX_LENGTH);
  return useDiscoverQuery(['search', q], (signal) => api.discoverSearch(q, signal));
}

export function useDiscoverTitle(type: VideoType, tmdbId: string, enabled = true) {
  return useDiscoverQuery(
    ['title', type, tmdbId],
    () => api.discoverTitle(type, tmdbId),
    enabled,
  );
}

export function useCredits(type: VideoType, tmdbId: string) {
  return useDiscoverQuery(['credits', type, tmdbId], () => api.discoverCredits(type, tmdbId));
}

export function useSeason(seriesId: number, seasonNumber: number, enabled: boolean) {
  return useDiscoverQuery(
    ['season', seriesId, seasonNumber],
    () => api.discoverSeason(seriesId, seasonNumber),
    enabled,
  );
}

export function usePerson(tmdbId: string) {
  return useDiscoverQuery(['person', tmdbId], () => api.discoverPerson(tmdbId));
}

export function useCollection(tmdbId: string) {
  return useDiscoverQuery(['collection', tmdbId], () => api.discoverCollection(tmdbId));
}

/**
 * The cast, trailer and recommendations for the pop-up of a title in the
 * library. It is complete without them, so it doesn't mention a failure.
 */
export function useTitleExtras(
  type: VideoType,
  tmdbId: number | null | undefined,
): DiscoverTitleDetailDto | undefined {
  return useDiscoverTitle(type, String(tmdbId), typeof tmdbId === 'number').data;
}

/** What the browse page shows: a genre, the trending titles, or else the popular ones. */
export interface BrowseChoice {
  type: VideoType;
  genre?: number;
  trending?: boolean;
}

/** The choice in the address; what makes no sense there is left out. */
export function useBrowseChoice(): [BrowseChoice, (choice: BrowseChoice) => void] {
  const [params, setParams] = useSearchParams();
  const rawGenre = params.get('genre') ?? '';
  const genre = /^[1-9]\d{0,8}$/.test(rawGenre) ? Number(rawGenre) : undefined;
  return [
    {
      type: params.get('type') === 'series' ? 'series' : 'movie',
      genre,
      trending: genre === undefined && params.get('list') === 'trending',
    },
    (choice) => setParams(browseParams(choice)),
  ];
}

/** All titles of a choice, a page at a time. */
export function useBrowse({ type, genre, trending = false }: BrowseChoice) {
  return useInfiniteQuery({
    queryKey: ['discover', 'browse', type, genre, trending],
    queryFn: ({ pageParam }) =>
      trending
        ? api.discoverTrending(type, pageParam)
        : api.discoverBrowse(type, genre, pageParam),
    initialPageParam: 1,
    getNextPageParam: ({ page, totalPages }) => (page < totalPages ? page + 1 : undefined),
    retry,
  });
}

/** Not in the library, requested or not. */
export function isNew({ libraryId }: Pick<DiscoverTitleDto, 'libraryId'>): boolean {
  return libraryId === null;
}

export function statusText(t: TFunction, status: DiscoverLibraryStatus): string {
  switch (status) {
    case 'available':
      return t('discover.status.available');
    case 'partly_available':
      return t('discover.status.partly');
    case 'missing':
      return t('discover.status.missing');
    case 'not_released':
      return t('discover.status.notReleased');
    case 'requested':
      return t('discover.status.requested');
    case 'not_in_library':
      return t('discover.status.new');
  }
}

export function yearOf({ releaseDate }: Pick<DiscoverTitleDto, 'releaseDate'>): number | null {
  return releaseDate === null ? null : Number(releaseDate.slice(0, 4));
}

/** The date when it is still to come. */
export function comingOn({ releaseDate }: Pick<DiscoverTitleDto, 'releaseDate'>): string | null {
  return releaseDate !== null && releaseDate > utcDayKey(new Date()) ? releaseDate : null;
}

export function scoreText(score: number, language: string): string {
  return score.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** "1927 movie, scored 8.1", or when it comes out. */
export function captionText(
  t: TFunction,
  language: string,
  title: Pick<DiscoverTitleDto, 'type' | 'releaseDate' | 'score'>,
): string {
  const coming = comingOn(title);
  if (coming !== null) {
    const date = dateText(coming, language);
    return title.type === 'movie'
      ? t('discover.caption.newMovie', { date })
      : t('discover.caption.newSeries', { date });
  }
  const kind = kindText(t, title.type, yearOf(title));
  return title.score === null
    ? kind
    : t('discover.caption.scored', { kind, score: scoreText(title.score, language) });
}
