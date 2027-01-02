import type { MouseEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ProgressPlayedRequest, ProgressUndoDto } from '@mediarr/shared';
import { api } from './api';
import { refreshProgress } from './progress';
import { useShowToast } from './toast';

/** Takes a change back. */
type TakeBack = () => Promise<unknown>;

interface Change {
  /** Answers how to take it back, if there is something to take back. */
  save: () => Promise<TakeBack | undefined>;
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

/** A button that changes something about a title at once, with an Undo in the message about it. */
export function useMark(
  mark: string,
  {
    refresh,
    errorText,
  }: {
    /** Resolves when the page shows the change. */
    refresh: () => Promise<void>;
    errorText: (error: unknown) => string;
  },
) {
  const show = useShowToast();
  const mutation = useMutation({
    mutationFn: ({ save }: Change) => save(),
    onSuccess: (takeBack, { text, returnTo }) => {
      show({
        text,
        returnTo,
        undo:
          takeBack &&
          (async () => {
            await takeBack();
            await refresh();
          }),
      });
      // Until then the button shows the old state, and must not be used again.
      return refresh();
    },
    onError: (error) => show({ text: errorText(error) }),
  });
  return (change: Omit<Change, 'returnTo'>, { keepsFocus = false } = {}): MarkButtonProps => ({
    'data-mark': mark,
    'aria-disabled': mutation.isPending,
    onClick: (event) => {
      // By the second click of a double click, the next title can be in this place.
      if (mutation.isPending || event.detail > 1) return;
      // A click by keyboard counts no presses of a mouse button.
      const isByKeyboard = event.detail === 0;
      mutation.mutate({ ...change, returnTo: isByKeyboard && !keepsFocus ? mark : undefined });
    },
  });
}

/** For what changes the progress of the user. */
function useProgressMark(mark: string) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMark(mark, {
    refresh: () => refreshProgress(queryClient),
    errorText: () => t('marks.failed'),
  });
}

async function saveMark(saved: Promise<ProgressUndoDto>): Promise<TakeBack> {
  const { undoId } = await saved;
  return () => api.undoMark(undoId);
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
  return useProgressMark(`played ${markId}`)(
    { save: () => saveMark(api.setPlayed({ title, played: !played })), text },
    { keepsFocus },
  );
}

/** Written out, since CI lints before it builds the shared types. */
export type MarkedTitle = {
  type: 'series' | 'movie' | 'album' | 'book' | 'audiobook';
  id: string;
};

/** Takes a title off what to go on with, or lets it come back. */
export function useNotInterestedButton(
  title: MarkedTitle,
  { name, notInterested }: { name: string; notInterested: boolean },
): MarkButtonProps {
  const { t } = useTranslation();
  return useProgressMark(`not interested ${title.id}`)({
    save: () => saveMark(api.setNotInterested({ title, notInterested: !notInterested })),
    text: notInterested ? t('marks.nowInterested', { name }) : t('marks.nowNotInterested', { name }),
  });
}
