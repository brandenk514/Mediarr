import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_READING_PREFERENCES } from '@mediarr/shared';
import type { BookView } from './book-view';
import type { PdfFile } from './pdf-file';
import { openPdfView } from './pdf-view';

/** How the view deals with PDF.js, which is made up here. jsdom lays nothing out. */

const pdfjs = vi.hoisted(() => ({
  getPage: vi.fn(),
  getOutline: vi.fn(),
  cleanedUp: [] as number[],
  /** What PDF.js was given to load the file with. */
  range: null as unknown as { requestDataRange(begin: number, end: number): void },
  /** PDF.js waits for a part, as it does without an end when one fails. */
  isOpening: false,
  onDataRange: vi.fn(),
}));
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker', () => ({
  default: class {
    terminate() {}
  },
}));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  version: '0',
  GlobalWorkerOptions: {},
  PDFDataRangeTransport: class {
    onDataRange = pdfjs.onDataRange;
  },
  PDFWorker: { create: () => ({ destroy: () => undefined }) },
  TextLayer: class {
    render = async () => undefined;
    cancel = () => undefined;
  },
  getDocument: ({ range }: { range: typeof pdfjs.range }) => {
    pdfjs.range = range;
    const pdf = { numPages: 9, getPage: pdfjs.getPage, getOutline: pdfjs.getOutline };
    return {
      destroy: async () => undefined,
      promise: pdfjs.isOpening ? new Promise(() => {}) : Promise.resolve(pdf),
    };
  },
}));

const page = (number: number) => ({
  getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
  render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
  streamTextContent: () => null,
  cleanup: () => pdfjs.cleanedUp.push(number),
});
const read = vi.fn<PdfFile['read']>();
const LOST = new TypeError('Failed to fetch');

let container: HTMLElement;
let view: BookView | undefined;
const events = { onToc: vi.fn(), onMove: vi.fn(), onError: vi.fn(), onKey: vi.fn() };

/** Opens the book at a page, counted from 0. */
async function open(at: number) {
  view = await openPdfView(container, { length: 100, read }, {
    version: 'v',
    start: { place: `pdf:v:${at}`, fraction: null },
    preferences: DEFAULT_READING_PREFERENCES,
    brokenPageText: 'Broken page',
    events,
  });
}
const damage = (broken: number) =>
  pdfjs.getPage.mockImplementation(async (number: number) => {
    if (number === broken) throw new Error('Page dictionary is damaged');
    return page(number);
  });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetAllMocks();
  pdfjs.cleanedUp = [];
  pdfjs.isOpening = false;
  pdfjs.getPage.mockImplementation(async (number: number) => page(number));
  pdfjs.getOutline.mockResolvedValue([]);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  Element.prototype.scrollTo ??= () => undefined;
  container = document.createElement('div');
  document.body.append(container);
});
afterEach(() => {
  view?.close();
  view = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

describe('a PDF', () => {
  it('goes on past a damaged page, which says so itself', async () => {
    damage(4);
    // The third page, which is next to it.
    await open(2);
    await settle();
    expect(container.querySelector('canvas')).not.toBeNull();
    expect(container).not.toHaveTextContent('Broken page');
    view!.turn(1);
    expect(container).toHaveTextContent('Broken page');
    view!.turn(1);
    await settle();
    expect(container.querySelector('canvas')).not.toBeNull();
    expect(events.onMove).toHaveBeenLastCalledWith(expect.objectContaining({ page: 5 }), true);
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('opens with a damaged first page', async () => {
    damage(1);
    await open(0);
    await settle();
    expect(container).toHaveTextContent('Broken page');
  });

  it('offers another try after a lost connection, but only once it is needed', async () => {
    // PDF.js says nothing of the part that it still waits for.
    pdfjs.getPage.mockImplementation((number: number) =>
      number === 4 ? new Promise(() => {}) : Promise.resolve(page(number)),
    );
    await open(2);
    await settle();
    read.mockRejectedValue(LOST);
    pdfjs.range.requestDataRange(10, 20);
    await settle();
    expect(events.onError).not.toHaveBeenCalled();
    view!.turn(1);
    expect(events.onError).toHaveBeenCalledWith(LOST);
  });

  it('offers another try when the page in view does not arrive', async () => {
    pdfjs.getPage.mockImplementation((number: number) =>
      number === 3 ? new Promise(() => {}) : Promise.resolve(page(number)),
    );
    await open(2);
    read.mockRejectedValue(LOST);
    pdfjs.range.requestDataRange(10, 20);
    await settle();
    expect(events.onError).toHaveBeenCalledExactlyOnceWith(LOST);
  });

  it.each(['the file', 'its first page'])(
    'does not wait without an end when the connection is lost before %s is there',
    async (what) => {
      if (what === 'the file') pdfjs.isOpening = true;
      else pdfjs.getPage.mockReturnValue(new Promise(() => {}));
      const opening = open(0);
      read.mockRejectedValue(LOST);
      pdfjs.range.requestDataRange(10, 20);
      await expect(opening).rejects.toBe(LOST);
    },
  );

  it('gives PDF.js the parts that it asks for, until it is closed', async () => {
    await open(0);
    read.mockResolvedValue(new Uint8Array([1, 2]).buffer);
    pdfjs.range.requestDataRange(10, 12);
    await settle();
    expect(read).toHaveBeenCalledWith(10, 12, expect.any(AbortSignal));
    expect(pdfjs.onDataRange).toHaveBeenCalledExactlyOnceWith(10, new Uint8Array([1, 2]));
    pdfjs.range.requestDataRange(12, 14);
    view!.close();
    await settle();
    expect(read.mock.lastCall![2].aborted).toBe(true);
    expect(pdfjs.onDataRange).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('lets PDF.js forget the pages that are far away', async () => {
    await open(0);
    for (let i = 0; i < 5; i += 1) {
      await settle();
      view!.turn(1);
    }
    expect(pdfjs.cleanedUp).toEqual(expect.arrayContaining([1, 2, 3]));
    expect(pdfjs.cleanedUp).not.toContain(6);
  });

  it('is there before its contents are known', async () => {
    let answer = (_items: unknown[]) => {};
    pdfjs.getOutline.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open(0);
    expect(events.onMove).toHaveBeenCalledWith(expect.objectContaining({ page: 1, tocIndex: -1 }), false);
    expect(events.onToc).not.toHaveBeenCalled();
    answer([{ title: 'Start', dest: [0], items: [] }]);
    await settle();
    expect(events.onToc).toHaveBeenCalledWith([{ label: 'Start', depth: 0, page: 0 }]);
    expect(events.onMove).toHaveBeenLastCalledWith(expect.objectContaining({ tocIndex: 0 }), false);
  });
});
