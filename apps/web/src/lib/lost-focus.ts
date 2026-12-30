/** The tile that a button belongs to, which is there longer than the button. */
export function tileAround(button: HTMLElement): HTMLElement | null {
  return button.closest('[data-tile]');
}

/**
 * After something changed the page: if the button that had the focus is gone,
 * moves the focus to the first of these places that is there, so that a
 * keyboard does not have to start at the top again.
 */
export async function rescueFocus(...places: (() => HTMLElement | null | undefined)[]): Promise<void> {
  // The change shows after the next render.
  await new Promise((resolve) => setTimeout(resolve));
  const active = document.activeElement;
  if (active !== null && active !== document.body) return;
  for (const place of places) {
    const target = place();
    if (target?.isConnected) {
      target.focus({ preventScroll: true });
      return;
    }
  }
}
