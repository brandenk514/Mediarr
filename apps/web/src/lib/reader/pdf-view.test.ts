import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_READING_PREFERENCES } from '@mediarr/shared';
import type { BookView } from './book-view';
import { openPdfView } from './pdf-view';

/** How the view deals with PDF.js, which is made up here. jsdom lays nothing out. */

const pdfjs = vi.hoisted(() => ({
  getPage: vi.fn(),
  getOutline: vi.fn(),
  cleanedUp: [] as number[],
}));
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker', () => ({
  default: class {
    terminate() {}
  },
}));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  version: '0',
  GlobalWorkerOptions: {},
  PDFWorker: { create: () => ({ destroy: () => undefined }) },
  TextLayer: class {
    render = async () => undefined;
    cancel = () => undefined;
  },
  getDocument: () => ({
    destroy: async () => undefined,
    promise: Promise.resolve({
      numPages: 9,
      getPage: pdfjs.getPage,
      getOutline: pdfjs.getOutline,
    }),
  }),
}));

const page = (number: number) => ({
  getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
  render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
  streamTextContent: () => null,
  cleanup: () => pdfjs.cleanedUp.push(number),
});
const lost = () => Object.assign(new Error('Unexpected server response (503)'), { name: 'ResponseException' });

let container: HTMLElement;
let view: BookView | undefined;
const events = { onToc: vi.fn(), onMove: vi.fn(), onError: vi.fn(), onKey: vi.fn() };

/** Opens the book at a page, counted from 0. */
async function open(at: number) {
  view = await openPdfView(container, '/file', {
    version: 'v',
    start: { place: `pdf:v:${at}`, fraction: null },
    preferences: DEFAULT_READING_PREFERENCES,
    brokenPageText: 'Broken page',
    events,
  });
}
const failAt = (broken: number, error: () => Error) =>
  pdfjs.getPage.mockImplementation(async (number: number) => {
    if (number === broken) throw error();
    return page(number);
  });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetAllMocks();
  pdfjs.cleanedUp = [];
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
    failAt(4, () => new Error('Page dictionary is damaged'));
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
    failAt(1, () => new Error('Page dictionary is damaged'));
    await open(0);
    await settle();
    expect(container).toHaveTextContent('Broken page');
  });

  it('offers another try after a lost connection, but only once it is needed', async () => {
    failAt(4, lost);
    await open(2);
    await settle();
    expect(events.onError).not.toHaveBeenCalled();
    view!.turn(1);
    expect(events.onError).toHaveBeenCalledWith(expect.objectContaining({ name: 'ResponseException' }));
  });

  it('does not open without a connection', async () => {
    failAt(1, lost);
    await expect(open(0)).rejects.toMatchObject({ name: 'ResponseException' });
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
