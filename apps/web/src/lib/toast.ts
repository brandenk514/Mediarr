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
  show: (toast: NewToast) => void;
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

/** Back to the button that was used, or to the page if that is gone with its tile. */
export function giveFocusBack(mark: string) {
  const target =
    [...document.querySelectorAll<HTMLElement>('[data-mark]')].find(
      (element) => element.dataset.mark === mark,
    ) ?? document.querySelector<HTMLElement>('main');
  target?.focus();
}
