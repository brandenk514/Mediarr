import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BookBookDetailDto, ReadingBookDto } from '@mediarr/shared';
import App from '../App';
import { Dialog } from '../components/Dialog';
import { api, ApiError } from '../lib/api';
import type { BookPosition, BookView, OpenBookOptions } from '../lib/reader/book-view';
import { openBook } from '../lib/reader/open-book';
import { UnreadableBookError } from '../lib/reader/unreadable-book-error';
import { NO_PROGRESS } from '../test/video';

/** The page of the reader (#440). What draws the book needs a real browser, so it is made up. */

vi.mock('../lib/reader/open-book', () => ({ openBook: vi.fn() }));
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: {
    me: vi.fn(),
    moduleVisibility: vi.fn(),
    booksLibrary: vi.fn(),
    bookDetail: vi.fn(),
    wantedGets: vi.fn(),
    titleProgress: vi.fn(),
    reportProgress: vi.fn(),
    readingBook: vi.fn(),
    setReadingPreferences: vi.fn(),
  },
}));

const PREFERENCES = { theme: 'dark', font: 'serif', size: 20, layout: 'pages' } as const;
const BOOK: ReadingBookDto = {
  ...{ title: 'The Time Machine', author: 'H. G. Wells', place: null, fraction: null },
  editions: [
    { id: 'e1', format: 'epub' },
    { id: 'e2', format: 'pdf' },
  ],
  preferences: PREFERENCES,
};
const DETAIL = {
  book: { id: 'b1', authorId: 'a1', title: 'The Time Machine', workKey: null, year: 1895, monitored: true, createdAt: '2026-01-01T00:00:00.000Z' },
  ...{ authorName: 'H. G. Wells', qualityProfileName: null, coverUrl: null },
  editions: [{ id: 'e1', bookId: 'b1', editionKey: null, isbn10: null, isbn13: null, format: 'epub', mediaItemId: null, filePath: 'a.epub', quality: null }],
} as unknown as BookBookDetailDto;

const POSITION: BookPosition = {
  ...{ place: 'epub:v:1:0', fraction: 0.4, tocIndex: 1, page: 2, pages: 9 },
  ...{ chapter: { number: 2, count: 3 }, hasPrevious: true, hasNext: true },
};

const TOC = [
  { label: 'One', depth: 0 },
  { label: 'Two', depth: 0 },
  { label: 'Two and a half', depth: 1 },
];
let options: Omit<OpenBookOptions, 'version'>;
let rightToLeft: boolean;
const view = {
  isRightToLeft: () => rightToLeft,
  turn: vi.fn(),
  turnChapter: vi.fn(),
  scroll: vi.fn(),
  goToEntry: vi.fn(),
  followLink: vi.fn(() => false),
  isLink: vi.fn(() => false),
  setPreferences: vi.fn(),
  setZoom: vi.fn(),
  close: vi.fn(),
} satisfies BookView;

async function openAt(address = '/read/b1') {
  window.history.pushState(null, '', '/settings');
  window.history.pushState(null, '', address);
  render(<App />);
  const user = userEvent.setup();
  return user;
}
const move = (change: Partial<BookPosition> = {}, byUser = true) =>
  act(() => options.events.onMove({ ...POSITION, ...change }, byUser));
const text = () => screen.getByRole('region', { name: 'Book text' });

beforeEach(() => {
  vi.resetAllMocks();
  rightToLeft = false;
  view.followLink.mockReturnValue(false);
  vi.mocked(openBook).mockImplementation(async (_container, _edition, _signal, own) => {
    options = own;
    own.events.onToc(TOC);
    own.events.onMove(POSITION, false);
    return view;
  });
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.booksLibrary).mockResolvedValue({ authors: [], total: 0 } as never);
  vi.mocked(api.bookDetail).mockResolvedValue(DETAIL);
  vi.mocked(api.readingBook).mockResolvedValue(BOOK);
  vi.mocked(api.titleProgress).mockResolvedValue(NO_PROGRESS);
  vi.mocked(api.reportProgress).mockResolvedValue({ applied: true, state: NO_PROGRESS });
  vi.mocked(api.setReadingPreferences).mockResolvedValue(undefined);
});
afterEach(async () => {
  cleanup();
  // The app forgets an opened book a moment after it is closed.
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe('the book reader', () => {
  it('opens over the pop-up, saves the place, and Escape leads back to Continue reading', async () => {
    const user = await openAt('/books/books/b1');
    await user.click(await screen.findByRole('link', { name: 'Read The Time Machine' }));
    expect(window.location.pathname).toBe('/read/b1');
    expect(await screen.findByText('Page 2 of 9 in this chapter')).toBeVisible();
    expect(screen.getByRole('progressbar', { name: 'How far you are in the book' })).toHaveAttribute('aria-valuenow', '40');
    expect(document.title).toBe('The Time Machine · Mediarr');
    expect(vi.mocked(openBook).mock.calls[0]![1]).toEqual({ id: 'e1', format: 'epub' });
    expect(text()).toHaveFocus();

    move({ place: 'epub:v:1:90', fraction: 0.45 });
    vi.mocked(api.titleProgress).mockResolvedValue({ ...NO_PROGRESS, place: 'epub:v:1:90', progress: 0.45 });
    await user.keyboard('{Escape}');
    await screen.findByRole('link', { name: 'Continue reading The Time Machine' });
    expect(window.location.pathname).toBe('/books/books/b1');
    expect(view.close).toHaveBeenCalledOnce();
    expect(api.reportProgress).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: { type: 'book', id: 'b1' }, place: 'epub:v:1:90@e1', fraction: 0.45 }),
    );
  });

  it('starts where the user was, and saves nothing until they move', async () => {
    vi.mocked(api.readingBook).mockResolvedValue({ ...BOOK, place: 'epub:v:2:7', fraction: 0.8 });
    const user = await openAt();
    await screen.findByText('Page 2 of 9 in this chapter');
    expect(options.start).toEqual({ place: 'epub:v:2:7', fraction: 0.8 });
    expect(vi.mocked(openBook).mock.calls[0]![1].id).toBe('e1');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(view.close).toHaveBeenCalled());
    expect(api.reportProgress).not.toHaveBeenCalled();
  });

  it('goes on in the edition that the user was reading, unless another one is asked for', async () => {
    vi.mocked(api.readingBook).mockResolvedValue({ ...BOOK, place: 'pdf:v:7@e2', fraction: 0.5 });
    await openAt();
    await screen.findByText('Page 2 of 9 in this chapter');
    expect(vi.mocked(openBook).mock.calls[0]![1]).toEqual({ id: 'e2', format: 'pdf' });
    expect(options.start).toEqual({ place: 'pdf:v:7', fraction: 0.5 });
    cleanup();
    vi.mocked(openBook).mockClear();
    await openAt('/read/b1?edition=e1');
    await screen.findByText('Page 2 of 9 in this chapter');
    expect(vi.mocked(openBook).mock.calls[0]![1]).toEqual({ id: 'e1', format: 'epub' });
  });

  it('leaves the keys to a dialog that lies over it', async () => {
    const user = await openAt();
    await screen.findByRole('button', { name: 'Contents' });
    const over = render(
      <Dialog title="Over the book" onClose={() => undefined}>
        <button type="button">Inside</button>
      </Dialog>,
    );
    await user.keyboard('{ArrowRight}{PageDown}');
    expect(view.turn).not.toHaveBeenCalled();
    over.unmount();
    await user.keyboard('{ArrowRight}');
    expect(view.turn).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('turns pages with the keyboard and the buttons', async () => {
    const user = await openAt();
    await screen.findByRole('button', { name: 'Contents' });
    await user.keyboard('{ArrowRight}{PageDown} {ArrowLeft}{PageUp}{Shift>} {/Shift}');
    expect(view.turn.mock.calls.flat()).toEqual([1, 1, 1, -1, -1, -1]);
    await user.keyboard('{ArrowDown}{ArrowUp}');
    expect(view.scroll.mock.calls.flat()).toEqual([1, -1]);

    view.turn.mockClear();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await user.click(screen.getByRole('button', { name: 'Previous page' }));
    // Pressed by the button that has the focus, and only once.
    await user.keyboard(' ');
    expect(view.turn.mock.calls.flat()).toEqual([1, -1, -1]);

    // From inside the text, where the page itself hears no keys.
    rightToLeft = true;
    act(() => options.events.onKey(new KeyboardEvent('keydown', { key: 'ArrowRight' })));
    expect(view.turn).toHaveBeenLastCalledWith(-1);
  });

  it('turns pages by tap and swipe, but not with the mouse, and follows links', async () => {
    await openAt();
    await screen.findByRole('button', { name: 'Contents' });
    vi.spyOn(text(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 800));
    const press = (from: number, to: number, pointerType: string) => {
      for (const [type, clientX] of [['pointerdown', from], ['pointerup', to]] as const) {
        const event = new MouseEvent(type, { bubbles: true, clientX, clientY: 300 });
        fireEvent(text(), Object.assign(event, { pointerType }));
      }
    };
    press(390, 390, 'touch');
    press(10, 10, 'touch');
    press(200, 200, 'touch');
    press(300, 100, 'touch');
    press(100, 300, 'touch');
    press(390, 390, 'mouse');
    expect(view.turn.mock.calls.flat()).toEqual([1, -1, 1, -1]);
    view.followLink.mockReturnValue(true);
    press(390, 390, 'touch');
    expect(view.turn).toHaveBeenCalledTimes(4);
  });

  it('has contents that say where the user is; Escape closes only them', async () => {
    const user = await openAt();
    const button = await screen.findByRole('button', { name: 'Contents' });
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const list = within(screen.getByRole('navigation', { name: 'Contents' }));
    expect(list.getByRole('button', { name: 'Two' })).toHaveAttribute('aria-current', 'location');
    expect(list.getByRole('button', { name: 'Two' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('navigation', { name: 'Contents' })).toBeNull();
    expect(button).toHaveFocus();
    expect(window.location.pathname).toBe('/read/b1');

    await user.click(button);
    await user.click(screen.getByRole('button', { name: 'Two and a half' }));
    expect(view.goToEntry).toHaveBeenCalledExactlyOnceWith(2);
    expect(text()).toHaveFocus();
  });

  it('applies and saves the settings, one after the other', async () => {
    const user = await openAt();
    await user.click(await screen.findByRole('button', { name: 'Text and page settings' }));
    await user.click(screen.getByRole('button', { name: /^Larger text/ }));
    expect(screen.getByText('Text size, 22')).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'Sepia' }));
    await user.click(screen.getByRole('radio', { name: 'Sans serif' }));
    await user.click(screen.getByRole('radio', { name: 'Scrolling' }));
    const chosen = { theme: 'sepia', font: 'sans', size: 22, layout: 'scrolling' };
    expect(view.setPreferences).toHaveBeenLastCalledWith(chosen);
    await waitFor(() => expect(api.setReadingPreferences).toHaveBeenLastCalledWith(chosen));
    expect(screen.getByText('Two')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Next chapter' }));
    expect(view.turnChapter).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('says when the settings were not saved', async () => {
    vi.mocked(api.setReadingPreferences).mockRejectedValue(new ApiError(503, null));
    const user = await openAt();
    await user.click(await screen.findByRole('button', { name: 'Text and page settings' }));
    await user.click(screen.getByRole('radio', { name: 'Light' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved');
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
  });

  it('zooms a PDF instead of changing its text', async () => {
    const user = await openAt('/read/b1?edition=e2');
    await user.click(await screen.findByRole('button', { name: 'Text and page settings' }));
    move({ chapter: null, page: 4, pages: 30 });
    expect(vi.mocked(openBook).mock.calls[0]![1]).toEqual({ id: 'e2', format: 'pdf' });
    expect(screen.getByText('Page 4 of 30')).toBeVisible();
    expect(screen.queryByRole('radio', { name: 'Serif' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Zoom out/ }));
    expect(view.setZoom).toHaveBeenLastCalledWith(1);
    await user.click(screen.getByRole('button', { name: /^Zoom in/ }));
    expect(view.setZoom).toHaveBeenLastCalledWith(1.25);
    expect(screen.getByText('Zoom, 125%')).toBeVisible();
    // Another try opens the book anew, with the zoom that the settings show.
    act(() => options.events.onError(new ApiError(503, null)));
    view.setZoom.mockClear();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(openBook).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.setZoom).toHaveBeenLastCalledWith(1.25));
    expect(api.setReadingPreferences).not.toHaveBeenCalled();
  });

  it.each([
    [new UnreadableBookError('protected'), 'copy-protected', false],
    [new UnreadableBookError('damaged'), 'may be damaged', false],
    [new ApiError(503, null), 'HTTP 503', true],
  ])('explains why a book does not open: %s', async (error, message, canRetry) => {
    vi.mocked(openBook).mockRejectedValueOnce(error);
    const user = await openAt();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    const retry = screen.queryByRole('button', { name: 'Try again' });
    expect(retry !== null).toBe(canRetry);
    if (retry === null) return;
    await user.click(retry);
    expect(await screen.findByText('Page 2 of 9 in this chapter')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when no edition can be read', async () => {
    vi.mocked(api.readingBook).mockResolvedValue({ ...BOOK, editions: [] });
    await openAt();
    expect(await screen.findByText(/^There is no EPUB or PDF/)).toHaveRole('alert');
    expect(openBook).not.toHaveBeenCalled();
  });
});
