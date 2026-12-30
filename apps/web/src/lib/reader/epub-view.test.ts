import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_READING_PREFERENCES } from '@mediarr/shared';
import { epubFixture, xhtml } from '../../test/epub';
import type { BookPosition, BookView } from './book-view';
import { openEpubView } from './epub-view';

/** What does not need a layout, which jsdom does not have: everything is at 0, 0 here. */

const BOOK = epubFixture({
  'one.xhtml': xhtml('<p>One <a href="two.xhtml">to  two</a></p>'),
  'two.xhtml': xhtml('<p>Two</p>'),
});

let container: HTMLElement;
let view: BookView | undefined;
const onMove = vi.fn<(position: BookPosition, byUser: boolean) => void>();
const onKey = vi.fn();
const onError = vi.fn();

async function open(theme: 'dark' | 'light' = 'dark') {
  view = openEpubView(container, BOOK, {
    version: 'v',
    start: { place: null, fraction: null },
    preferences: { ...DEFAULT_READING_PREFERENCES, theme },
    brokenPageText: 'Broken',
    events: { onToc: vi.fn(), onMove, onError, onKey },
  });
  await vi.waitFor(() => expect([onError.mock.calls, onMove.mock.calls.length]).toEqual([[], 1]));
  return container.querySelector('iframe')!.contentDocument!;
}
const chapter = () => onMove.mock.lastCall![0].chapter!.number;

beforeEach(() => {
  onMove.mockReset();
  onKey.mockReset();
  onError.mockReset();
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  Element.prototype.scrollTo ??= () => undefined;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  container = document.createElement('div');
  container.tabIndex = 0;
  document.body.append(container);
});
afterEach(() => {
  view?.close();
  container.remove();
  vi.unstubAllGlobals();
});

describe('links in an EPUB', () => {
  it('are followed by a click, which is what a screen reader sends', async () => {
    const inside = await open();
    inside.querySelector<HTMLElement>('[data-reader-link]')!.click();
    await vi.waitFor(() => expect(chapter()).toBe(2));
    expect(container.querySelector('button')).toBeNull();
  });

  it('are followed with Enter, and other keys go to the page', async () => {
    const inside = await open();
    const link = inside.querySelector('[data-reader-link]')!;
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onKey).toHaveBeenCalledOnce();
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => expect(chapter()).toBe(2));
    expect(onKey).toHaveBeenCalledOnce();
  });

  it('are buttons of the page where the frame is silent, as in Safari', async () => {
    const RealEvent = Event;
    // The event that the view tests the frame with never arrives.
    vi.stubGlobal('Event', class extends RealEvent {
      constructor(type: string) {
        super(type === 'reader-check' ? 'lost' : type);
      }
    });
    const inside = await open();
    const link = inside.querySelector('[data-reader-link]')!;
    expect(link.hasAttribute('tabindex')).toBe(false);
    expect(container.querySelector('iframe')!.tabIndex).toBe(-1);
    const button = container.querySelector('button')!;
    expect(button).toHaveAttribute('aria-label', 'to two');
    button.focus();
    button.click();
    await vi.waitFor(() => expect(chapter()).toBe(2));
    expect(container).toHaveFocus();
    // The next chapter has no links.
    expect(container.querySelector('button')).toBeNull();
  });
});

describe('drawings in an EPUB', () => {
  const styles = (inside: Document) => [...inside.querySelectorAll('style')].at(-1)!.textContent!;

  it('are on white paper in the dark theme only', async () => {
    expect(styles(await open('dark'))).toContain('img, svg { background-color: #ffffff');
    view!.setPreferences({ ...DEFAULT_READING_PREFERENCES, theme: 'light' });
    expect(styles(container.querySelector('iframe')!.contentDocument!)).not.toContain('#ffffff');
  });
});
