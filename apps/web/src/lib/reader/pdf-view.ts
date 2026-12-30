import {
  getDocument,
  GlobalWorkerOptions,
  PDFWorker,
  TextLayer,
  version as libraryVersion,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import PdfJsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker';
import {
  placeIn,
  type BookPosition,
  type BookView,
  type OpenBookOptions,
  type TocEntry,
} from './book-view';
import { UnreadableBookError } from './unreadable-book-error';

/** Fonts, character maps and decoders, which vite.config.ts puts there. */
const ASSETS = `/assets/pdfjs-${libraryVersion}`;
/** The file is read in parts of this size, as the pages need them. */
const PART_BYTES = 512 * 1024;
const PAGE_GAP = 16;
const LINE_STEP = 80;
/** How much of a screen stays in view when scrolling by one. */
const OVERLAP = 0.1;
const SCROLLING_WIDTH = 900;
/** Browsers draw nothing on a canvas that is too large; an iPhone has the lowest limit. */
const MAX_CANVAS_PIXELS = 16_000_000;
/** More entries than this only slow down opening the book. */
const MAX_TOC = 2000;

interface Entry extends TocEntry {
  /** From 0; null until it is known, or when the entry leads nowhere. */
  page: number | null;
}

type OutlineItem = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number];

function toUnreadable(error: unknown): unknown {
  const name = error instanceof Error ? error.name : '';
  if (name === 'PasswordException') return new UnreadableBookError('protected');
  if (name === 'InvalidPDFException') return new UnreadableBookError('damaged');
  return error;
}

/**
 * Shows a PDF with PDF.js (#440), one page at a time or all below each other.
 * PDF.js draws the pages itself: scripts in the file are never run, and links
 * in it do nothing.
 */
export async function openPdfView(
  container: HTMLElement,
  url: string,
  { version, start, preferences: initial, events }: OpenBookOptions,
): Promise<BookView> {
  const owner = container.ownerDocument;
  const port = new PdfJsWorker();
  const worker = PDFWorker.create({ port });
  const absolute = (path: string) => new URL(`${ASSETS}/${path}/`, window.location.href).href;
  const loading = getDocument({
    url: new URL(url, window.location.href).href,
    withCredentials: true,
    worker,
    rangeChunkSize: PART_BYTES,
    // Only what is looked at: a PDF can be hundreds of megabytes.
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: absolute('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: absolute('standard_fonts'),
    wasmUrl: absolute('wasm'),
    iccUrl: absolute('iccs'),
    enableXfa: false,
  });
  async function destroy(): Promise<void> {
    await loading.destroy().catch(() => undefined);
    worker.destroy();
    port.terminate();
  }

  let pdf: PDFDocumentProxy;
  let firstSize: { width: number; height: number };
  try {
    pdf = await loading.promise;
    firstSize = sizeOf(await pdf.getPage(1));
  } catch (error) {
    void destroy();
    throw toUnreadable(error);
  }

  const count = pdf.numPages;
  const lastPage = count - 1;
  let preferences = initial;
  let zoom = 1;
  let current = firstPage();
  let isClosed = false;
  let expectedTop = 0;
  let scrollFrame = 0;

  const sheets = Array.from({ length: count }, (_, index) => createSheet(index));
  const list = owner.createElement('div');
  list.style.cssText = `display:flex;flex-direction:column;align-items:center;gap:${PAGE_GAP}px;min-width:100%;width:max-content`;
  container.append(list);

  function sizeOf(page: PDFPageProxy): { width: number; height: number } {
    const { width, height } = page.getViewport({ scale: 1 });
    return { width, height };
  }

  function firstPage(): number {
    const own = placeIn(start.place, 'pdf', version);
    const page = own?.[0] ?? Math.round((start.fraction ?? 0) * lastPage);
    return Math.min(Math.max(page, 0), lastPage);
  }

  const isPaged = () => preferences.layout === 'pages';

  /** One page: its place in the list, and what is drawn on it while it is near. */
  function createSheet(index: number) {
    const element = owner.createElement('div');
    element.style.cssText = 'position:relative;flex-shrink:0;background:#fff;overflow:hidden';
    element.role = 'img';
    let size = firstSize;
    let drawn: { scale: number; stop(): void } | null = null;
    const scale = () => {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      const fit = isPaged()
        ? Math.min(width / size.width, height / size.height)
        : Math.min(width, SCROLLING_WIDTH) / size.width;
      return fit * zoom;
    };
    function resize(): void {
      const own = scale();
      element.style.width = `${Math.floor(size.width * own)}px`;
      element.style.height = `${Math.floor(size.height * own)}px`;
      element.style.setProperty('--total-scale-factor', String(own));
      element.style.setProperty('--scale-factor', String(own));
      element.style.setProperty('--scale-round-x', '1px');
      element.style.setProperty('--scale-round-y', '1px');
    }
    function clear(): void {
      drawn?.stop();
      drawn = null;
      element.replaceChildren();
    }
    async function draw(): Promise<void> {
      if (drawn !== null && drawn.scale === scale()) return;
      drawn?.stop();
      let isStopped = false;
      let task: RenderTask | null = null;
      let textLayer: TextLayer | null = null;
      const own = {
        scale: scale(),
        stop() {
          isStopped = true;
          task?.cancel();
          textLayer?.cancel();
        },
      };
      drawn = own;
      const page = await pdf.getPage(index + 1);
      if (isStopped) return;
      const real = sizeOf(page);
      if (real.width !== size.width || real.height !== size.height) {
        // Not all pages of a book are alike. What is above must not push the text away.
        const before = element.offsetHeight;
        size = real;
        resize();
        own.scale = scale();
        if (!isPaged() && index < current) {
          scrollTo(container.scrollTop + element.offsetHeight - before);
        }
      }
      const viewport = page.getViewport({ scale: own.scale });
      const pixels = viewport.width * viewport.height;
      const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / pixels));
      const canvas = owner.createElement('canvas');
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.cssText = 'display:block;width:100%;height:100%';
      task = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      await task.promise;
      if (isStopped) return;
      const text = owner.createElement('div');
      text.className = 'textLayer';
      // The old picture stays until the new one is there.
      element.replaceChildren(canvas, text);
      element.removeAttribute('role');
      textLayer = new TextLayer({
        textContentSource: page.streamTextContent(),
        container: text,
        viewport,
      });
      await textLayer.render();
    }
    return {
      element,
      resize,
      clear,
      draw() {
        draw().catch((error: unknown) => {
          const { name } = error as Error;
          if (isClosed || name === 'RenderingCancelledException' || name === 'AbortException') return;
          events.onError(toUnreadable(error));
        });
      },
    };
  }

  function scrollTo(top: number): void {
    container.scrollTo({ top, left: container.scrollLeft, behavior: 'instant' });
    expectedTop = container.scrollTop;
  }

  /** Draws the pages in view and those next to them, and forgets the others. */
  function drawNear(): void {
    const reach = isPaged() ? 1 : 2;
    sheets.forEach((sheet, index) => {
      if (Math.abs(index - current) > reach + 1) sheet.clear();
    });
    sheets[current]!.draw();
    for (let distance = 1; distance <= reach; distance += 1) {
      sheets[current + distance]?.draw();
      sheets[current - distance]?.draw();
    }
  }

  function layOut(): void {
    for (const sheet of sheets) sheet.resize();
    if (isPaged()) {
      list.replaceChildren(sheets[current]!.element);
      list.style.minHeight = '100%';
      list.style.justifyContent = 'center';
    } else {
      list.replaceChildren(...sheets.map(({ element }) => element));
      list.style.minHeight = '';
      list.style.justifyContent = '';
    }
  }

  function goTo(page: number, byUser: boolean): void {
    const next = Math.min(Math.max(page, 0), lastPage);
    current = next;
    if (isPaged()) {
      list.replaceChildren(sheets[next]!.element);
      scrollTo(0);
    } else {
      scrollTo(sheets[next]!.element.offsetTop - list.offsetTop);
    }
    drawNear();
    events.onMove(position(), byUser);
  }

  function relayOut(): void {
    layOut();
    goTo(current, false);
  }

  const canScrollOn = () =>
    container.scrollTop + container.clientHeight < container.scrollHeight - 2;

  const entries: Entry[] = [];

  function position(): BookPosition {
    const isOver = current === lastPage || (!isPaged() && !canScrollOn());
    return {
      place: `pdf:${version}:${current}`,
      fraction: isOver ? 1 : current / Math.max(lastPage, 1),
      tocIndex: entries.findLastIndex(({ page }) => page !== null && page <= current),
      page: current + 1,
      pages: count,
      chapter: null,
      hasPrevious: current > 0 || container.scrollTop > 2,
      hasNext: current < lastPage || canScrollOn(),
    };
  }

  /** Which page an entry of the contents is about. */
  async function pageOf({ dest }: OutlineItem): Promise<number | null> {
    try {
      const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
      const page: unknown = target?.[0];
      if (typeof page === 'number') return page;
      return page == null ? null : await pdf.getPageIndex(page as Parameters<typeof pdf.getPageIndex>[0]);
    } catch {
      return null;
    }
  }

  async function readToc(): Promise<void> {
    const found: { item: OutlineItem; depth: number }[] = [];
    const collect = (items: OutlineItem[], depth: number): void => {
      for (const item of items) {
        if (found.length >= MAX_TOC) return;
        found.push({ item, depth });
        collect(item.items as OutlineItem[], depth + 1);
      }
    };
    collect((await pdf.getOutline().catch(() => null)) ?? [], 0);
    const pages = await Promise.all(found.map(({ item }) => pageOf(item)));
    found.forEach(({ item, depth }, index) => {
      const label = item.title.replace(/\s+/g, ' ').trim();
      const page = pages.at(index) ?? null;
      if (label !== '' && page !== null) entries.push({ label, depth, page });
    });
  }

  function onScroll(): void {
    window.cancelAnimationFrame(scrollFrame);
    scrollFrame = window.requestAnimationFrame(() => {
      if (isPaged() || Math.abs(container.scrollTop - expectedTop) < 2) return;
      expectedTop = container.scrollTop;
      // The page that the upper part of the window shows.
      const line = container.scrollTop + container.clientHeight / 3 + list.offsetTop;
      const at = sheets.findLastIndex(({ element }) => element.offsetTop <= line);
      current = Math.max(at, 0);
      drawNear();
      events.onMove(position(), true);
    });
  }

  await readToc();
  let isFirst = true;
  const observer = new ResizeObserver(() => {
    // It also tells the size at the start, which `relayOut` below has seen.
    if (!isFirst) relayOut();
    isFirst = false;
  });
  container.addEventListener('scroll', onScroll, { passive: true });
  relayOut();
  observer.observe(container);

  return {
    toc: entries,
    isRightToLeft: () => false,
    turn(by) {
      const canScroll = by > 0 ? canScrollOn() : container.scrollTop > 2;
      if (canScroll) {
        // A page that is larger than the window is read from top to bottom first.
        const top = by * container.clientHeight * (1 - OVERLAP);
        container.scrollBy({ top, behavior: 'instant' });
      } else if (isPaged() && current + by >= 0 && current + by < count) {
        goTo(current + by, true);
        if (by < 0) scrollTo(container.scrollHeight);
      }
    },
    turnChapter: () => undefined,
    scroll(by) {
      container.scrollBy({ top: by * LINE_STEP, behavior: 'instant' });
    },
    goToEntry(index) {
      const page = entries[index]?.page; // eslint-disable-line security/detect-object-injection -- the index of an entry
      if (page != null) goTo(page, true);
    },
    followLink: () => false,
    isLink: () => false,
    setPreferences(next) {
      const isSame = next.layout === preferences.layout;
      preferences = next;
      if (!isSame) relayOut();
    },
    setZoom(next) {
      zoom = next;
      relayOut();
    },
    close() {
      isClosed = true;
      observer.disconnect();
      window.cancelAnimationFrame(scrollFrame);
      container.removeEventListener('scroll', onScroll);
      for (const sheet of sheets) sheet.clear();
      list.remove();
      void destroy();
    },
  };
}

// PDF.js asks for it even though each view brings a worker of its own.
GlobalWorkerOptions.workerSrc = 'unused';
