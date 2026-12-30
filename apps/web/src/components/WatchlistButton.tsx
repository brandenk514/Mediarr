import { useTranslation } from 'react-i18next';
import { useWatchlistButton, type WatchlistedTitle } from '../lib/watchlist';
import { buttonClass } from './Button';
import { BookmarkIcon } from './icons';

/** A round button on a cover. */
export const COVER_BUTTON_CLASS =
  'grid size-11 cursor-pointer place-items-center rounded-full bg-canvas/85 hover:bg-control aria-disabled:cursor-default aria-disabled:opacity-60';

/**
 * With a mouse, what is on a cover shows when it is over the tile. Until then a
 * tap goes through it: a laptop can have a touch screen. What it is in must not
 * catch the tap either, and has `pointer-events-none`.
 */
export const ON_HOVER_CLASS =
  'pointer-events-auto motion-safe:transition-opacity [@media(hover:hover)]:not-focus-within:not-group-hover/tile:pointer-events-none [@media(hover:hover)]:not-focus-within:not-group-hover/tile:opacity-0';

/** On a cover (#533). It stays visible while the title is on the list. */
export function WatchlistCoverButton({ title }: { title: WatchlistedTitle }) {
  const { t } = useTranslation();
  const { isOnList, button } = useWatchlistButton(title);
  if (isOnList === undefined) return null;
  const { title: name } = title;
  return (
    <button
      type="button"
      title={isOnList ? t('watchlist.onList') : t('watchlist.add')}
      aria-label={
        isOnList ? t('watchlist.removeNamed', { name }) : t('watchlist.addNamed', { name })
      }
      className={`${COVER_BUTTON_CLASS} ${isOnList ? 'pointer-events-auto text-accent-ink' : `text-white ${ON_HOVER_CLASS}`}`}
      {...button}
    >
      <BookmarkIcon filled={isOnList} />
    </button>
  );
}

/** The same with words, in a title's pop-up or, `large`, on a large picture. */
export function WatchlistButton({
  title,
  size = 'normal',
  text,
}: {
  title: WatchlistedTitle;
  size?: 'normal' | 'large';
  /** While the title is not on the list; "Watchlist" without it. */
  text?: string;
}) {
  const { t } = useTranslation();
  const { isOnList, button } = useWatchlistButton(title);
  if (isOnList === undefined) return null;
  return (
    <button
      type="button"
      aria-pressed={isOnList}
      className={buttonClass('neutral', size)}
      {...button}
    >
      <BookmarkIcon filled={isOnList} />
      {isOnList ? t('watchlist.onList') : (text ?? t('watchlist.title'))}
    </button>
  );
}
