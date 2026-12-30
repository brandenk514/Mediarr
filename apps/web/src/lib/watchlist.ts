import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { WatchlistIdsDto } from '@mediarr/shared';
import { api } from './api';
import type { VideoType } from './discover';
import { watchlistErrorText } from './error-text';
import { useMark, type MarkButtonProps } from './marks';
import { moduleOf } from './requests';

/** The movies and series that a user wants to remember (#533), in the library or not. */

export const WATCHLIST_PATH = '/watchlist';

export interface WatchlistedTitle {
  type: VideoType;
  tmdbId: number;
  title: string;
}

function refreshWatchlist(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ['watchlist'] });
}

/** Whether a title is on the list, and the button that changes it. */
export function useWatchlistButton({ type, tmdbId, title: name }: WatchlistedTitle): {
  /** Undefined until it is known. */
  isOnList: boolean | undefined;
  button: MarkButtonProps;
} {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const module = moduleOf(type);
  const { data: isOnList } = useQuery({
    queryKey: ['watchlist', 'ids'],
    queryFn: api.watchlistIds,
    // Many tiles ask at once, and again whenever more of them show up.
    staleTime: 60_000,
    // So that only the tiles of a changed title are drawn again.
    select: ({ titles }: WatchlistIdsDto) =>
      titles.some((one) => one.module === module && one.tmdbId === tmdbId),
  });
  const mark = useMark(`watchlist ${type} ${tmdbId}`, {
    refresh: () => refreshWatchlist(queryClient),
    errorText: (error) => watchlistErrorText(t, error, type),
  });
  const title = { module, tmdbId };
  return {
    isOnList,
    button: isOnList
      ? mark({
          save: async () => {
            const { undoId } = await api.removeFromWatchlist(title);
            return undoId === null ? undefined : () => api.undoWatchlistRemoval(undoId);
          },
          text: t('watchlist.removed', { name }),
        })
      : mark({
          save: async () => {
            const { added } = await api.addToWatchlist(title);
            // Added elsewhere before, such as on a phone: Undo must not remove that.
            return added ? () => api.removeFromWatchlist(title) : undefined;
          },
          text: t('watchlist.added', { name }),
        }),
  };
}
