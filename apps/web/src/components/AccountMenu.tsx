import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { UserDto } from '@mediarr/shared';
import { posterInitial } from '../lib/media-helpers';
import { REQUESTS_PATH, usePendingCount } from '../lib/requests';
import { WATCHLIST_PATH } from '../lib/watchlist';

const ITEM =
  'flex min-h-11 w-full cursor-pointer items-center rounded-md px-3.5 text-left text-base text-ink hover:bg-control';

/** The button with the user's initial, and what opens below it. */
export function AccountMenu({ user, onSignOut }: { user: UserDto; onSignOut: () => void }) {
  const { t } = useTranslation();
  const waiting = usePendingCount();
  const { username: name, role } = user;
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // On the document, because the menu can be open without having the focus:
    // after a click on its text, or in Safari, which doesn't focus buttons.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onBlur={(event) => {
        // Without a relatedTarget the focus went nowhere, as when someone
        // clicks the text in the menu.
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={
          waiting > 0
            ? t('account.buttonWaiting', { name, count: waiting })
            : t('account.button', { name })
        }
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
        className="group relative grid size-11 cursor-pointer place-items-center rounded-md"
      >
        <span className="grid size-8.5 place-items-center rounded-md bg-control text-[17px] font-bold text-ink group-hover:bg-line-control/50 motion-safe:transition-colors">
          {posterInitial(name)}
        </span>
        {waiting > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-px -right-0.75 h-5 min-w-5 rounded-full bg-accent px-1.25 text-center text-[13px] leading-5 font-bold text-on-accent"
          >
            {waiting > 99 ? '99+' : waiting}
          </span>
        )}
      </button>
      {open && (
        <div
          id={menuId}
          className="absolute top-full right-0 z-10 mt-2 w-58 rounded-lg bg-raised p-2 shadow-2xl shadow-black/60"
        >
          <p className="px-3.5 pt-2 text-[15px] text-ink-muted wrap-anywhere">
            {t('account.signedInAs', { name })}
          </p>
          <p className="px-3.5 pb-2 text-sm text-ink-muted">
            {role === 'admin' ? t('account.roleAdmin') : t('account.roleUser')}
          </p>
          <ul>
            <li>
              <Link to={REQUESTS_PATH} onClick={close} className={ITEM}>
                {t('requests.title')}{' '}
                {waiting > 0 && (
                  <span className="ml-auto pl-6 font-bold text-accent-ink">{waiting}</span>
                )}
              </Link>
            </li>
            <li>
              <Link to={WATCHLIST_PATH} onClick={close} className={ITEM}>
                {t('watchlist.title')}
              </Link>
            </li>
            <li>
              <Link to="/settings/users" onClick={close} className={ITEM}>
                {t('account.settings')}
              </Link>
            </li>
            <li>
              <button type="button" onClick={onSignOut} className={ITEM}>
                {t('account.signOut')}
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
