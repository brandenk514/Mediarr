import {
  contentWidth,
  placeIn,
  type BookPosition,
  type BookView,
  type OpenBookOptions,
} from './book-view';
import { openEpub, resolveInBook, type EpubChapter } from './epub';
import {
  chapterStyles,
  FRAME_PAGE,
  FRAME_SANDBOX,
  isRightToLeft,
  LINK_ATTRIBUTE,
  showChapter,
} from './epub-content';
import { indexText, type TextIndex } from './text-index';
import { READER_FONTS, READER_THEMES } from './themes';

/** Between two columns, and between two pages. */
const GAP = 72;
/** Narrower columns than this are hard to read, so there is only one. */
const MIN_COLUMN = 380;
const MAX_WIDTH = { pages: 1120, scrolling: 700 };
/** How much of a screen stays in view when scrolling by one. */
const OVERLAP = 0.1;
const LINE_STEP = 80;

/**
 * Whether the page hears of what happens in the frame. Safari runs no listener
 * in a frame without scripts, not even one of the page (WebKit bug 218086).
 */
function hearsEvents(inside: Document): boolean {
  let isHeard = false;
  const listener = () => (isHeard = true);
  inside.addEventListener('reader-check', listener, { once: true });
  inside.dispatchEvent(new Event('reader-check'));
  return isHeard;
}

/** Where to go in a chapter once it is laid out. */
type Target =
  | { at: 'offset'; offset: number }
  | { at: 'share'; share: number }
  | { at: 'fragment'; fragment: string }
  | { at: 'end' };

const START: Target = { at: 'offset', offset: 0 };

interface Shown {
  chapter: number;
  text: TextIndex;
  isRightToLeft: boolean;
  images: string[];
  /** The entries of the contents in this chapter, by where they start. */
  entries: { index: number; offset: number }[];
}

/**
 * Shows an EPUB one chapter at a time, in columns or as one long page (#440).
 *
 * The frame is as large as the whole chapter, and `container` scrolls to a part
 * of it. The mouse and fingers never reach the frame: without scripts in it,
 * Safari tells the page nothing of what happens there (WebKit bug 218086).
 */
export function openEpubView(
  container: HTMLElement,
  bytes: Uint8Array,
  { version, start, preferences: initial, events }: OpenBookOptions,
): BookView {
  const book = openEpub(bytes);
  const weights = book.chapters.map(({ weight }: EpubChapter) => weight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const weightBefore = (chapter: number) =>
    weights.slice(0, chapter).reduce((sum, weight) => sum + weight, 0);
  const lastChapter = book.chapters.length - 1;

  let preferences = initial;
  let shown: Shown | null = null;
  /** Where the user went last. A new layout goes back to it, so that no place is lost. */
  let anchor = 0;
  /** Paged: the distance from one page to the next, and how many there are. */
  let step = 1;
  let pages = 1;
  let page = 0;
  /** Where the reader itself scrolled to; any other place, the user went to. */
  let expected = { left: 0, top: 0 };
  let scrollFrame = 0;
  let isClosed = false;
  /** Counts what was asked for, so that a slow chapter does not come up after a newer one. */
  let request = 0;

  const frame = container.ownerDocument.createElement('iframe');
  frame.setAttribute('sandbox', FRAME_SANDBOX);
  frame.srcdoc = FRAME_PAGE;
  frame.title = container.getAttribute('aria-label') ?? '';
  frame.style.cssText = 'display:block;border:0;margin:0 auto;pointer-events:none;background:none';

  let bookStyles: HTMLStyleElement;
  let readerStyles: HTMLStyleElement;
  let flow: HTMLElement;
  /** Over the frame, with a button for each link; null where the links themselves work. */
  let linkLayer: HTMLElement | null = null;

  const isPaged = () => preferences.layout === 'pages';

  /** What the frame looks like; `width` and `height` are those of one page. */
  function styles(width: number, height: number): string {
    const { text, scheme } = READER_THEMES[preferences.theme];
    const isPicture = shown?.text.length === 0;
    const isOneColumn = width < 2 * MIN_COLUMN + GAP || shown?.isRightToLeft || isPicture;
    const column = isOneColumn ? width : (width - GAP) / 2;
    // In a layer, what is important wins over what is important in the book.
    // Drawings are made for white paper: black lines would vanish in the dark.
    return `@layer reader {
      html { margin: 0 !important; padding: 0 !important; background: none !important; font-size: ${preferences.size}px !important; color-scheme: ${scheme}; overflow: hidden !important; width: auto !important; height: auto !important; }
      body { box-sizing: border-box !important; display: block !important; position: static !important; float: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important; width: ${width}px !important; min-width: 0 !important; max-width: none !important; min-height: 0 !important; max-height: none !important; background: none !important; color: ${text} !important; font-size: 1rem !important; font-family: ${READER_FONTS[preferences.font]} !important; direction: ltr !important; writing-mode: horizontal-tb !important; overflow: visible !important; overflow-wrap: break-word;
        ${isPaged() ? `height: ${height}px !important; columns: auto ${column}px !important; column-gap: ${GAP}px !important; column-fill: auto !important;` : 'height: auto !important; columns: auto !important;'} }
      body > div { writing-mode: horizontal-tb !important;${isPicture ? ' text-align: center !important;' : ''} }
      body * { color: inherit !important; background-color: transparent !important; background-image: none !important; font-family: inherit !important; text-shadow: none !important; }
      pre, code, kbd, samp, tt, pre *, code * { font-family: ui-monospace, Menlo, Consolas, monospace !important; }
      pre { white-space: pre-wrap !important; }
      ${scheme === 'dark' ? `img, svg { background-color: ${READER_THEMES.light.background} !important; color: ${READER_THEMES.light.text} !important; }` : ''}
      img, svg { max-width: 100% !important; max-height: ${height}px !important; object-fit: contain; break-inside: avoid; }
      [${LINK_ATTRIBUTE}] { text-decoration: underline; }
      [${LINK_ATTRIBUTE}]:focus-visible { outline: 3px solid ${text}; outline-offset: 2px; }
      h1, h2, h3, h4, h5, h6 { break-after: avoid; }
    }
    @layer base { body { line-height: 1.62; orphans: 2; widows: 2; } }`;
  }

  function layOut(): void {
    if (shown === null) return;
    const limit = isPaged() ? MAX_WIDTH.pages : MAX_WIDTH.scrolling;
    // Whole and even, so that both columns are whole and no page is off by a fraction.
    const width = Math.max(2, Math.floor(Math.min(contentWidth(container), limit) / 2) * 2);
    const height = Math.max(1, Math.floor(container.clientHeight));
    readerStyles.textContent = styles(width, height);
    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    if (isPaged()) {
      step = width + GAP;
      const all = Math.max(flow.ownerDocument.body.scrollWidth, width);
      pages = Math.max(1, Math.ceil((all + GAP - 1) / step));
      frame.style.width = `${pages * step}px`;
    } else {
      frame.style.height = `${Math.ceil(flow.ownerDocument.body.getBoundingClientRect().height)}px`;
    }
    placeLinkButtons();
  }

  /**
   * In Safari, a link with the focus could be neither followed nor left with
   * Escape. So the focus stays out of the frame there, and goes to buttons of
   * the page that lie over the links. The mouse goes through them, as elsewhere.
   */
  function placeLinkButtons(): void {
    if (linkLayer === null) return;
    linkLayer.style.left = `${frame.offsetLeft}px`;
    linkLayer.style.top = `${frame.offsetTop}px`;
    const links = [...flow.querySelectorAll(`[${LINK_ATTRIBUTE}]`)];
    const focused = [...linkLayer.children].indexOf(container.ownerDocument.activeElement!);
    linkLayer.replaceChildren(
      ...links.map((link) => {
        const button = container.ownerDocument.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'link');
        button.setAttribute('aria-label', (link.textContent ?? '').replace(/\s+/g, ' ').trim());
        const rect = link.getClientRects()[0];
        // Hidden in the book.
        button.hidden = rect === undefined;
        const { left = 0, top = 0, width = 0, height = 0 } = rect ?? {};
        button.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;padding:0;border:0;background:none`;
        button.addEventListener('click', () => {
          container.focus({ preventScroll: true });
          follow(link);
        });
        return button;
      }),
    );
    // A new layout must not take the focus away.
    (linkLayer.children[focused] as HTMLElement | undefined)?.focus({ preventScroll: true });
  }

  /** The page of a paged chapter that something drawn there is on. */
  const pageOf = ({ left }: { left: number }) =>
    Math.min(Math.max(Math.floor((left + 1) / step), 0), pages - 1);

  /** The top of the window, in the frame. */
  function scrolledTo(): number {
    return container.getBoundingClientRect().top - frame.getBoundingClientRect().top;
  }

  const canScrollOn = () =>
    container.scrollTop + container.clientHeight < container.scrollHeight - 2;

  /** The first text that can be seen. */
  function offsetInView(): number {
    const { text } = shown!;
    if (isPaged()) return page === 0 ? 0 : text.firstWhere((rect) => pageOf(rect) >= page);
    const top = scrolledTo();
    return top <= 0 ? 0 : text.firstWhere((rect) => rect.bottom > top);
  }

  function scrollTo(left: number, top: number): void {
    container.scrollTo({ left, top, behavior: 'instant' });
    expected = { left: container.scrollLeft, top: container.scrollTop };
  }

  function goToPage(to: number): void {
    page = Math.min(Math.max(to, 0), pages - 1);
    scrollTo(page * step, 0);
  }

  function goToOffset(offset: number): void {
    const { text } = shown!;
    const rect = offset === 0 ? null : text.rectAt(offset);
    if (isPaged()) {
      goToPage(offset === 0 ? 0 : rect === null ? pages - 1 : pageOf(rect));
      return;
    }
    const top =
      offset === 0
        ? 0
        : container.scrollTop - scrolledTo() + (rect?.top ?? frame.clientHeight);
    scrollTo(0, top);
  }

  function position(): BookPosition {
    const { chapter, text, entries } = shown!;
    const isLastPart = isPaged() ? page === pages - 1 : !canScrollOn();
    // A chapter of only pictures has no text to go by.
    const share =
      text.length > 0 ? anchor / text.length : isPaged() ? page / pages : 0;
    const isOver = chapter === lastChapter && isLastPart;
    // Without the end of the last chapter, the last page would never be the end.
    const fraction = isOver
      ? 1
      : Math.min((weightBefore(chapter) + share * weights[chapter]!) / totalWeight, 0.9999);
    // Up to the end of the page, a heading further down it is where the user is.
    const inView = entries.filter(({ offset }) => offset <= anchor || isInView(offset));
    const before = book.toc.findLastIndex((entry) => entry.chapter < chapter);
    return {
      place: `epub:${version}:${chapter}:${anchor}`,
      fraction,
      tocIndex: inView.at(-1)?.index ?? before,
      page: isPaged() ? page + 1 : 1,
      pages: isPaged() ? pages : 1,
      chapter: { number: chapter + 1, count: book.chapters.length },
      hasPrevious: chapter > 0 || (isPaged() ? page > 0 : container.scrollTop > 2),
      hasNext: !isOver,
    };
  }

  function isInView(offset: number): boolean {
    if (!isPaged()) return false;
    const rect = shown!.text.rectAt(offset);
    return rect !== null && pageOf(rect) <= page;
  }

  /** Tells the page where the user is now. */
  function moved(byUser: boolean): void {
    if (byUser) anchor = offsetInView();
    events.onMove(position(), byUser);
  }

  function relayOut(): void {
    if (shown === null) return;
    layOut();
    // Without any text, the page is all there is to go by.
    if (isPaged() && shown.text.length === 0) goToPage(page);
    else goToOffset(anchor);
    moved(false);
  }

  /** The place in the text that a target names, where it names one. */
  function offsetOf(target: Target): number | null {
    const { length } = shown!.text;
    if (target.at === 'offset') return Math.min(target.offset, length);
    if (target.at === 'share') return Math.min(Math.round(target.share * length), length);
    return null;
  }

  function goTo(target: Target): void {
    const { text } = shown!;
    switch (target.at) {
      case 'offset':
      case 'share':
        goToOffset(offsetOf(target)!);
        break;
      case 'end':
        if (isPaged()) goToPage(pages - 1);
        else scrollTo(0, container.scrollHeight);
        break;
      case 'fragment': {
        const element = frame.contentDocument!.getElementById(target.fragment);
        if (element === null) goToOffset(0);
        else if (!isPaged() || element.getClientRects().length === 0) goToOffset(text.offsetOf(element));
        else goToPage(pageOf(element.getClientRects()[0]!));
      }
    }
  }

  async function show(chapter: number, target: Target, byUser: boolean): Promise<void> {
    if (shown?.chapter === chapter) {
      goTo(target);
      moved(byUser);
      return;
    }
    request += 1;
    const own = request;
    const { path } = book.chapters[chapter]!;
    const source = book.document(path);
    const images = new Map<string, string | null>();
    const inBook = (href: string) => resolveInBook(path, href);
    const css = source === null ? '' : chapterStyles(source, (href) => {
      const file = inBook(href);
      return file && book.text(file.path);
    });
    for (const url of shown?.images ?? []) URL.revokeObjectURL(url);
    shown = null;
    if (linkLayer?.contains(container.ownerDocument.activeElement)) {
      container.focus({ preventScroll: true });
    }
    linkLayer?.replaceChildren();
    bookStyles.textContent = css;
    // One chapter that cannot be read must not end the book.
    if (source === null) flow.replaceChildren();
    else {
      showChapter(source, flow, {
        imageUrl(href) {
          if (/^data:image\//i.test(href)) return href;
          const file = inBook(href);
          if (file === null) return null;
          if (!images.has(file.path)) {
            const image = book.image(file.path);
            images.set(file.path, image && URL.createObjectURL(image));
          }
          return images.get(file.path) ?? null;
        },
        link(href) {
          const to = inBook(href);
          const known = to && book.chapters.some((other) => other.path === to.path);
          return known ? JSON.stringify([to.path, to.fragment]) : null;
        },
      });
    }
    if (linkLayer !== null) {
      for (const link of flow.querySelectorAll(`[${LINK_ATTRIBUTE}]`)) {
        link.removeAttribute('role');
        link.removeAttribute('tabindex');
      }
    }
    const rightToLeft = source !== null && isRightToLeft(source, css);
    flow.dir = rightToLeft ? 'rtl' : 'ltr';
    // Their size decides what is on which page.
    await Promise.all(
      [...flow.querySelectorAll('img')].map((image) => image.decode?.().catch(() => undefined)),
    );
    if (isClosed || own !== request) {
      for (const url of images.values()) if (url !== null) URL.revokeObjectURL(url);
      return;
    }
    const text = indexText(flow);
    shown = {
      ...{ chapter, text, isRightToLeft: rightToLeft },
      images: [...images.values()].filter((url) => url !== null),
      entries: book.toc.flatMap((entry, index) => {
        if (entry.chapter !== chapter) return [];
        const element = entry.fragment && frame.contentDocument!.getElementById(entry.fragment);
        return [{ index, offset: element ? text.offsetOf(element) : 0 }];
      }),
    };
    layOut();
    goTo(target);
    // The exact place that was saved, not the start of the page it is on here:
    // else every device with other pages would move the user back a little.
    if (!byUser) anchor = offsetOf(target) ?? offsetInView();
    moved(byUser);
  }

  /** From what was saved, by this file or another one of the book. */
  function firstTarget(): [number, Target] {
    const own = placeIn(start.place, 'epub', version);
    if (own !== null) {
      const [chapter = 0, offset = 0] = own;
      if (chapter <= lastChapter) return [chapter, { at: 'offset', offset }];
    }
    const reached = (start.fraction ?? 0) * totalWeight;
    const chapter = Math.max(
      0,
      weights.findLastIndex((_, index) => weightBefore(index) <= reached),
    );
    const share = (reached - weightBefore(chapter)) / weights[chapter]!;
    return [chapter, { at: 'share', share: Math.min(share, 1) }];
  }

  function open(chapter: number, target: Target, byUser = true): void {
    show(chapter, target, byUser).catch((error: unknown) => {
      if (!isClosed) events.onError(error);
    });
  }

  function follow(link: Element): void {
    const [path, fragment] = JSON.parse(link.getAttribute(LINK_ATTRIBUTE)!) as [string, string | null];
    const chapter = book.chapters.findIndex((other) => other.path === path);
    open(chapter, fragment === null ? START : { at: 'fragment', fragment });
  }

  /** Follows the link that a key or a click in the frame was on. */
  function followFrom(event: Event): boolean {
    const link = (event.target as Element).closest?.(`[${LINK_ATTRIBUTE}]`);
    if (!link) return false;
    event.preventDefault();
    container.focus({ preventScroll: true });
    follow(link);
    return true;
  }

  function linkAt(clientX: number, clientY: number): Element | null {
    const inside = frame.contentDocument;
    if (shown === null || !inside) return null;
    const { left, top } = frame.getBoundingClientRect();
    const element = inside.elementFromPoint(clientX - left, clientY - top);
    return element?.closest(`[${LINK_ATTRIBUTE}]`) ?? null;
  }

  // The user scrolled, or a link further on got the focus and was brought into view.
  function onScroll(): void {
    window.cancelAnimationFrame(scrollFrame);
    scrollFrame = window.requestAnimationFrame(() => {
      const { scrollLeft, scrollTop } = container;
      const isExpected =
        Math.abs(scrollLeft - expected.left) < 2 && Math.abs(scrollTop - expected.top) < 2;
      if (shown === null || isExpected) return;
      if (isPaged()) goToPage(Math.floor((scrollLeft + step / 2) / step));
      else expected = { left: scrollLeft, top: scrollTop };
      moved(true);
    });
  }
  container.addEventListener('scroll', onScroll, { passive: true });

  const observer = new ResizeObserver(() => relayOut());

  frame.addEventListener(
    'load',
    () => {
      const inside = frame.contentDocument!;
      bookStyles = inside.createElement('style');
      readerStyles = inside.createElement('style');
      inside.head.append(bookStyles, readerStyles);
      flow = inside.createElement('div');
      inside.body.append(flow);
      if (hearsEvents(inside)) {
        // By keyboard, the focus can be on a link in the text.
        inside.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' || !followFrom(event)) events.onKey(event);
        });
        // The mouse does not reach the frame, but screen readers click on links.
        inside.addEventListener('click', followFrom);
      } else {
        frame.tabIndex = -1;
        linkLayer = container.ownerDocument.createElement('div');
        linkLayer.style.cssText = 'position:absolute;pointer-events:none';
        container.append(linkLayer);
      }
      observer.observe(container);
      const [chapter, target] = firstTarget();
      open(chapter, target, false);
    },
    { once: true },
  );
  container.append(frame);

  function turnTo(by: 1 | -1): void {
    if (shown === null) return;
    const { chapter } = shown;
    if (isPaged()) {
      if (page + by >= 0 && page + by < pages) {
        goToPage(page + by);
        moved(true);
        return;
      }
    } else if (by > 0 ? canScrollOn() : container.scrollTop > 2) {
      const top = by * container.clientHeight * (1 - OVERLAP);
      // The `scroll` event says where that led.
      container.scrollBy({ top, behavior: 'instant' });
      return;
    }
    const next = chapter + by;
    if (next >= 0 && next <= lastChapter) open(next, by > 0 ? START : { at: 'end' });
  }

  if (book.toc.length > 0) events.onToc(book.toc);

  return {
    isRightToLeft: () => shown?.isRightToLeft ?? false,
    turn: turnTo,
    turnChapter(by) {
      if (shown === null) return;
      const isAtStart = isPaged() ? page === 0 : container.scrollTop <= 2;
      const next = by < 0 && !isAtStart ? shown.chapter : shown.chapter + by;
      if (next >= 0 && next <= lastChapter) open(next, START);
    },
    scroll(by) {
      if (!isPaged()) container.scrollBy({ top: by * LINE_STEP, behavior: 'instant' });
    },
    goToEntry(index) {
      const { chapter, fragment } = book.toc[index]!; // eslint-disable-line security/detect-object-injection -- the index of an entry
      open(chapter, fragment === null ? START : { at: 'fragment', fragment });
    },
    followLink(clientX, clientY) {
      const link = linkAt(clientX, clientY);
      if (link !== null) follow(link);
      return link !== null;
    },
    isLink: (clientX, clientY) => linkAt(clientX, clientY) !== null,
    setPreferences(next) {
      preferences = next;
      relayOut();
    },
    setZoom: null,
    close() {
      isClosed = true;
      observer.disconnect();
      window.cancelAnimationFrame(scrollFrame);
      container.removeEventListener('scroll', onScroll);
      for (const url of shown?.images ?? []) URL.revokeObjectURL(url);
      shown = null;
      frame.remove();
      linkLayer?.remove();
    },
  };
}
