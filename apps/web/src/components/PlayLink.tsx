import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { watchAddress, type WatchedTitle, type WatchState } from '../lib/watch';
import { buttonClass } from './Button';
import { PlayIcon } from './icons';

/** Play, or Resume: opens the video player over the current page (#608). */
export function PlayLink({
  title,
  name,
  isStarted,
  isMain = false,
}: {
  title: WatchedTitle;
  /** For screen readers, which hear many of these. */
  name: string;
  /** The user is in the middle of it. */
  isStarted: boolean;
  /** The main action of its view, in white. */
  isMain?: boolean;
}) {
  const { t } = useTranslation();
  const state: WatchState = { below: useLocation() };
  return (
    <Link
      to={watchAddress(title)}
      state={state}
      aria-label={isStarted ? t('play.resumeNamed', { name }) : t('play.playNamed', { name })}
      className={`${buttonClass(isMain ? 'play' : 'neutral', isMain ? 'large' : 'normal')} ${
        isMain ? '' : 'min-w-26'
      }`}
      onClick={(event) => {
        // As in TitleLink: opens once, and gets the focus back afterwards.
        const isOpen = event.currentTarget.pathname === window.location.pathname;
        if (event.detail > 1 || isOpen) event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
    >
      {isMain && <PlayIcon />}
      {isStarted ? t('play.resume') : t('play.play')}
    </Link>
  );
}
