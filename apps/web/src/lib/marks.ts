import type { MouseEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ProgressPlayedRequest, ProgressUndoDto } from '@mediarr/shared';
import { api } from './api';
import { refreshProgress } from './progress';
import { useShowToast } from './toast';

interface Change {
  save: () => Promise<ProgressUndoDto>;
  /** Said once it is saved. */
  text: string;
  returnTo: string | undefined;
}

/** What a mark button needs. Spread it on the button. */
export interface MarkButtonProps {
  onClick: (event: MouseEvent<HTMLElement>) => void;
  'aria-disabled': boolean;
  /** How the focus finds the button again, also when it was gone for a while. */
  'data-mark': string;
}

function useMark(mark: string) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const show = useShowToast();
  const mutation = useMutation({
    mutationFn: ({ save }: Change) => save(),
    onSuccess: ({ undoId }, { text, returnTo }) => {
      show({
        text,
        returnTo,
        undo: async () => {
          await api.undoMark(undoId);
          await refreshProgress(queryClient);
        },
      });
      // Until then the button shows the old state, and must not be used again.
      return refreshProgress(queryClient);
    },
    onError: () => show({ text: t('marks.failed') }),
  });
  return (change: Omit<Change, 'returnTo'>, { keepsFocus = false } = {}): MarkButtonProps => ({
    'data-mark': mark,
    'aria-disabled': mutation.isPending,
    onClick: (event) => {
      if (mutation.isPending) return;
      // A click by keyboard counts no presses of a mouse button.
      const isByKeyboard = event.detail === 0;
      mutation.mutate({ ...change, returnTo: isByKeyboard && !keepsFocus ? mark : undefined });
    },
  });
}

export function episodeToMark(id: string): ProgressPlayedRequest['title'] {
  return { type: 'episode', id };
}

/** Every episode of a season that has a file. */
export function seasonToMark(seriesId: string, seasonNumber: number): ProgressPlayedRequest['title'] {
  return { type: 'series', id: seriesId, seasonNumber };
}

/** Marks a title as played, or a book as read; or takes that back. */
export function usePlayedButton(
  title: ProgressPlayedRequest['title'],
  {
    name,
    played,
    keepsFocus,
    markId = title.id,
  }: {
    name: string;
    /** What it is now. */
    played: boolean;
    /** For a list where one after the other gets marked. */
    keepsFocus?: boolean;
    /** By which the focus finds the button again, if the title in its place can change. */
    markId?: string;
  },
): MarkButtonProps {
  const { t } = useTranslation();
  const text =
    title.type === 'book'
      ? played
        ? t('marks.nowUnread', { name })
        : t('marks.nowRead', { name })
      : played
        ? t('marks.nowUnplayed', { name })
        : t('marks.nowPlayed', { name });
  return useMark(`played ${markId}`)(
    { save: () => api.setPlayed({ title, played: !played }), text },
    { keepsFocus },
  );
}

export type MarkedTitle = { type: 'series' | 'movie' | 'album' | 'book'; id: string };

/** Takes a title off what to go on with, or lets it come back. */
export function useNotInterestedButton(
  title: MarkedTitle,
  { name, notInterested }: { name: string; notInterested: boolean },
): MarkButtonProps {
  const { t } = useTranslation();
  return useMark(`not interested ${title.id}`)({
    save: () => api.setNotInterested({ title, notInterested: !notInterested }),
    text: notInterested ? t('marks.nowInterested', { name }) : t('marks.nowNotInterested', { name }),
  });
}
