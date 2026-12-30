import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useNotInterestedButton, usePlayedButton, type MarkedTitle } from '../lib/marks';
import { buttonClass } from './Button';
import { CheckIcon, NotInterestedIcon } from './icons';

export interface MarkState {
  hasFile: boolean;
  played: boolean;
  /** In the middle of it, maybe for the second time. */
  isStarted: boolean;
  notInterested: boolean;
}

/** The marks in words, for the status of a title. */
export function markTexts(
  t: TFunction,
  type: MarkedTitle['type'],
  state: MarkState | undefined,
): string[] {
  if (state === undefined) return [];
  const texts: string[] = [];
  if (state.notInterested) {
    texts.push(state.isStarted ? t('marks.notInterestedKept') : t('marks.notInterested'));
  }
  if (state.played && !state.isStarted) {
    texts.push(type === 'book' ? t('marks.markedRead') : t('marks.played'));
  }
  return texts;
}

function playedText(t: TFunction, type: MarkedTitle['type'], isDone: boolean): string {
  if (type === 'book') return isDone ? t('marks.markUnread') : t('marks.markRead');
  if (isDone) return t('marks.markUnplayed');
  return type === 'series' ? t('marks.markSeriesPlayed') : t('marks.markPlayed');
}

/** "Mark as played" and "Not interested" in a title's pop-up (#614). */
export function TitleMarks({
  title,
  name,
  state,
}: {
  title: MarkedTitle;
  name: string;
  state: MarkState;
}) {
  const { t } = useTranslation();
  // Someone who watches it again can finish it by hand, too.
  const isDone = state.played && !state.isStarted;
  const played = usePlayedButton(title, { name, played: isDone });
  const notInterested = useNotInterestedButton(title, { name, ...state });
  return (
    <>
      <button type="button" className={buttonClass()} {...played}>
        <CheckIcon />
        {playedText(t, title.type, isDone)}
      </button>
      <button type="button" className={buttonClass()} {...notInterested}>
        <NotInterestedIcon />
        {state.notInterested ? t('marks.interestedAgain') : t('marks.notInterested')}
      </button>
    </>
  );
}
