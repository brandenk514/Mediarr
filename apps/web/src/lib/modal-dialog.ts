import {
  useEffectEvent,
  useLayoutEffect,
  type RefObject,
  type SyntheticEvent,
} from 'react';

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [tabindex], audio[controls], video[controls]';

function focusable(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.tabIndex >= 0 && !el.matches(':disabled') && (el.checkVisibility?.() ?? true),
  );
}

/** Open dialogs, the one on top last. Only that one answers the keyboard. */
const openDialogs: HTMLDialogElement[] = [];

/** For a dialog that listens to keys by itself: whether they are meant for it. */
export function isTopDialog(dialog: HTMLDialogElement | null): boolean {
  return dialog !== null && openDialogs.at(-1) === dialog;
}

interface ModalDialogOptions {
  /** Escape, or the back gesture on a phone. */
  onClose: () => void;
  /** Puts the focus into the dialog. Gets the controls in it, in order. */
  focusOnOpen: (controls: HTMLElement[]) => void;
  /** Gets the focus on closing; otherwise whatever had it before. */
  returnFocus?: RefObject<HTMLElement | null>;
}

/**
 * Opens a native `<dialog>` as a modal for as long as it is rendered, keeps the
 * focus in it, and gives it back afterwards. Spread the result on the element.
 */
export function useModalDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  { onClose, focusOnOpen, returnFocus }: ModalDialogOptions,
) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const dialog = dialogRef.current;
    if (!dialog || event.defaultPrevented || openDialogs.at(-1) !== dialog) return;
    // Escape while composing text cancels the composition.
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      onClose();
    }
    if (event.key !== 'Tab') return;
    // Wrap at either end. Focus can also sit outside the dialog (clicking its
    // text moves focus to the body), so Tab brings it back in.
    const controls = focusable(dialog);
    const first = controls[0];
    const last = controls.at(-1);
    const active = document.activeElement;
    const outside = !dialog.contains(active) || active === dialog;
    if (event.shiftKey && (outside || active === first)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && (outside || active === last)) {
      event.preventDefault();
      first?.focus();
    }
  });

  const openWithFocus = useEffectEvent(focusOnOpen);
  const focusOnClose = useEffectEvent((opener: Element | null) => {
    const target = returnFocus?.current ?? opener;
    if (target instanceof HTMLElement) target.focus();
  });

  // A layout effect, so that closing runs while the dialog is still in the page.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    openDialogs.push(dialog);
    openWithFocus(focusable(dialog));
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', listener);
    return () => {
      window.removeEventListener('keydown', listener);
      openDialogs.splice(openDialogs.indexOf(dialog), 1);
      dialog.close();
      // A dialog stacked on top of this one — the discard guard's
      // confirmation — is still modal while this cleanup runs, and focus
      // outside the topmost modal dialog is inert, so a synchronous focus
      // there is dropped on the floor. Hand the focus return to a
      // microtask, by which time every dialog of the closing commit has
      // closed and the target can take the focus again.
      if (document.querySelector('dialog[open]') !== null) {
        queueMicrotask(() => focusOnClose(opener));
      } else {
        focusOnClose(opener);
      }
    };
  }, []);

  return {
    onCancel(event: SyntheticEvent<HTMLDialogElement>) {
      // The back gesture on a phone. File inputs send a cancel event too.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      onClose();
    },
    onClose(event: SyntheticEvent<HTMLDialogElement>) {
      // The browser may close it without asking. Our own close() in
      // StrictMode's second run is followed by opening again.
      // The event comes late: a dialog that is gone was closed by our caller.
      const { currentTarget: dialog } = event;
      if (event.target === dialog && dialog.isConnected && !dialog.open) onClose();
    },
  };
}
