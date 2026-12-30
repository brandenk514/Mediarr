import { createContext, use } from 'react';

export interface NewToast {
  text: string;
  /** Resolves when it is taken back and the page shows that. */
  undo?: () => Promise<void>;
  /**
   * The `data-mark` of the button behind it, when it was used by keyboard: the
   * focus goes to Undo, which is far away, and comes back afterwards.
   */
  returnTo?: string;
}

export interface Toast extends NewToast {
  id: number;
}

interface ToastContextValue {
  toast: Toast | null;
  /** With `after`, the id of an earlier message: only if there was no newer one since. */
  show: (toast: NewToast, after?: number) => void;
  dismiss: () => void;
  /** The places a message can appear in, the one on top last. */
  outlets: readonly string[];
  addOutlet: (id: string, isPage: boolean) => () => void;
}

export const ToastContext = createContext<ToastContextValue | null>(null);

/** Shows a short message at the bottom of the screen. Does nothing without a `ToastProvider`. */
export function useShowToast(): (toast: NewToast) => void {
  return use(ToastContext)?.show ?? (() => {});
}

/**
 * Back to the button that was used, or to the page if that is gone with its
 * tile. In a `dialog`, only to what is in there: the page behind it can have a
 * button for the same title, but cannot take the focus.
 */
export function giveFocusBack(mark: string, dialog: Element | null) {
  const target =
    [...(dialog ?? document).querySelectorAll<HTMLElement>('[data-mark]')].find(
      (element) => element.dataset.mark === mark,
    ) ??
    (dialog === null
      ? document.querySelector<HTMLElement>('main')
      : dialog.querySelector<HTMLElement>('button'));
  target?.focus();
}
