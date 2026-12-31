import type { MouseEvent } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { tileAround, watchFocus } from '../lib/lost-focus';
import {
  useRequestAction,
  useTitleRequest,
  type RequestAction,
  type RequestedTitle,
} from '../lib/requests';
import { Button, type ButtonVariant } from './Button';

/** `main` for the one title a view is about, `row` for a list, `tile` below a cover. */
type Look = 'main' | 'row' | 'tile';

function buttonText(t: TFunction, action: RequestAction, look: Look): string {
  switch (action) {
    case 'request':
      return look === 'tile' ? t('requests.requestPlus') : t('requests.request');
    case 'approve':
      return t('requests.approve');
    case 'cancel':
      // Next to "Requested" on a tile, which has little room.
      return look === 'tile' ? t('requests.cancel') : t('requests.cancelRequest');
  }
}

function buttonLabel(t: TFunction, action: RequestAction, name: string): string {
  switch (action) {
    case 'request':
      return t('requests.requestNamed', { name });
    case 'approve':
      return t('requests.approveNamed', { name });
    case 'cancel':
      return t('requests.cancelNamed', { name });
  }
}

/**
 * Request, Cancel request or, for admins, Approve (#344). Nothing for a title
 * in the library, or one that someone else asked for.
 */
export function RequestButton({ title, look }: { title: RequestedTitle; look: Look }) {
  const { t } = useTranslation();
  const { action, isBusy, run } = useRequestAction(title);
  if (title.libraryId !== null || action === null) return null;

  async function onClick({ currentTarget }: MouseEvent<HTMLElement>) {
    const rescueFocus = watchFocus(currentTarget);
    // Approved titles are in the library, where nothing is left to request.
    const tile = tileAround(currentTarget);
    const dialog = currentTarget.closest('dialog');
    await run();
    await rescueFocus(
      () => tile?.querySelector('a'),
      () => dialog?.querySelector('button'),
      () => document.querySelector('main'),
    );
  }

  const variant: ButtonVariant = action === 'cancel' ? 'neutral' : look === 'main' ? 'accent' : 'soft';
  return (
    // aria-disabled, not disabled: a click must not drop the keyboard focus.
    <Button
      variant={variant}
      size={look === 'main' ? 'large' : 'normal'}
      className={look === 'tile' && action === 'request' ? 'w-full' : 'shrink-0'}
      aria-label={buttonLabel(t, action, title.title)}
      aria-disabled={isBusy}
      onClick={(event) => void onClick(event)}
    >
      {buttonText(t, action, look)}
    </Button>
  );
}

/** Below a tile: the button, and who asked for the title already. */
export function RequestControl({ title }: { title: RequestedTitle }) {
  const { requestedText } = useTitleRequest(title);
  return (
    // Below a square or book cover there is too little room for both in one line.
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
      {requestedText !== null && (
        <p className="max-w-full min-w-0 px-0.5 font-semibold wrap-anywhere text-ink-soft">{requestedText}</p>
      )}
      <RequestButton title={title} look="tile" />
    </div>
  );
}
