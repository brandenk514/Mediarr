/** The tile that a button belongs to, which is there longer than the button. */
export function tileAround(button: HTMLElement): HTMLElement | null {
  return button.closest('[data-tile]');
}

/**
 * Call it when a button is used, and what it answers after that changed the
 * page: if the button had the focus and is gone, the focus moves to the first
 * of these places that is there, so that a keyboard does not have to start at
 * the top again. Safari doesn't focus buttons on click, so there is nothing to
 * give back then, and the next key must not press a button nobody went to.
 */
export function watchFocus(button: HTMLElement) {
  const hadFocus = document.activeElement === button;
  return async (...places: (() => HTMLElement | null | undefined)[]): Promise<void> => {
    // The change shows after the next render.
    await new Promise((resolve) => setTimeout(resolve));
    if (!hadFocus || button.isConnected) return;
    const active = document.activeElement;
    // The user has gone on to something else in the meantime.
    if (active !== null && active !== document.body) return;
    for (const place of places) {
      const target = place();
      if (target?.isConnected) {
        target.focus({ preventScroll: true });
        return;
      }
    }
  };
}
