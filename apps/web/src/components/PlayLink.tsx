import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { watchAddress, type WatchedTitle, type WatchState } from '../lib/watch';
import { buttonClass } from './Button';
import { PlayIcon } from './icons';

const LOOK_CLASS = {
  /** The main action of its view, in white. */
  main: buttonClass('play', 'large'),
  /** One of many in a list. */
  row: `${buttonClass()} min-w-26`,
  /** The same in white, where Play is the only thing to do. */
  whiteRow: `${buttonClass('play')} min-w-26`,
  /** Below a tile, as wide as that. */
  tile: buttonClass(),
  /** On a cover, with only the icon. */
  cover:
    'grid size-11 place-items-center rounded-full bg-play text-on-play hover:bg-ink-soft [&>svg]:size-4.5',
};

/** Play, or Resume: opens the video player over the current page (#608). */
export function PlayLink({
  title,
  name,
  isStarted,
  look = 'row',
}: {
  title: WatchedTitle;
  /** For screen readers, which hear many of these. */
  name: string;
  /** The user is in the middle of it. */
  isStarted: boolean;
  look?: keyof typeof LOOK_CLASS;
}) {
  const { t } = useTranslation();
  const state: WatchState = { below: useLocation() };
  const text = isStarted ? t('play.resume') : t('play.play');
  return (
    <Link
      to={watchAddress(title)}
      state={state}
      aria-label={isStarted ? t('play.resumeNamed', { name }) : t('play.playNamed', { name })}
      title={look === 'cover' ? text : undefined}
      className={LOOK_CLASS[look]}
      onClick={(event) => {
        // As in TitleLink: opens once, and gets the focus back afterwards.
        const isOpen = event.currentTarget.pathname === window.location.pathname;
        if (event.detail > 1 || isOpen) event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
    >
      {(look === 'main' || look === 'cover') && <PlayIcon />}
      {look !== 'cover' && text}
    </Link>
  );
}
