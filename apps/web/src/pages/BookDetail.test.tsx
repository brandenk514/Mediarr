import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import BookDetail from './BookDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type { BookBookDetailDto, BookEditionDto, BookGrabDto, UserDto } from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      bookDetail: vi.fn(),
      bookReleasesSearch: vi.fn(),
      bookGrabRelease: vi.fn(),
      bookGrabs: vi.fn(),
      setBookMonitored: vi.fn(),
      titleProgress: vi.fn(),
      readingBook: vi.fn(),
      bookSending: vi.fn(),
    },
  };
});

const ADMIN: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

const VIEWER: UserDto = {
  id: 'u2',
  username: 'viewer',
  role: 'user',
  createdAt: '2026-12-09T00:00:00.000Z',
};

function editionDto(overrides: Partial<BookEditionDto> = {}): BookEditionDto {
  return {
    id: 'edition-1',
    bookId: 'book-1',
    editionKey: 'OL12345W',
    isbn10: '034541826X',
    isbn13: '9780345418265',
    format: 'epub',
    filePath: '/data/media/books/rick-riordan/the-lightning-thief.epub',
    quality: { format: 'epub', gradedFrom: 'filename' },
    ...overrides,
  };
}

function detailFixture(
  overrides: Partial<BookBookDetailDto> = {},
): BookBookDetailDto {
  return {
    book: {
      id: 'book-1',
      authorId: 'author-1',
      title: 'The Lightning Thief',
      workKey: 'OL26321W',
      year: 2005,
      monitored: true,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    authorName: 'Rick Riordan',
    qualityProfileName: null,
    coverUrl: '/cover',
    editions: [editionDto()],
    ...overrides,
  };
}

const GRAB_RELEASE_TITLE = 'Rick Riordan - The Lightning Thief (2005) [EPUB]';
const GRAB_MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

function grabDto(overrides: Partial<BookGrabDto> = {}): BookGrabDto {
  return {
    id: 'grab-1',
    bookId: 'book-1',
    title: GRAB_RELEASE_TITLE,
    downloadUrl: GRAB_MAGNET,
    guid: 'guid-1',
    size: 2048,
    seeders: 4,
    category: 7020,
    clientId: 'client-1',
    clientName: 'Home Transmission',
    torrentId: 'torrent-1',
    status: 'sent',
    reason: null,
    rootFolderId: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function renderDetail(user: UserDto = ADMIN) {
  vi.mocked(api.me).mockResolvedValue({ user });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onUnknown = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/books/books/book-1']}>
          <Routes>
            <Route path="/books/books/:id" element={<BookDetail onUnknown={onUnknown} />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { onUnknown };
}

/** Renders the book and opens its second tab. */
async function openManage(user: UserDto = ADMIN) {
  renderDetail(user);
  const name = user.role === 'admin' ? 'Manage' : 'Details';
  await userEvent.click(await screen.findByRole('tab', { name }));
}

/** What the Details list says next to a label. */
function detailOf(label: string): HTMLElement {
  return within(screen.getByText(label, { selector: 'dt' }).parentElement!).getByRole('definition');
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.bookDetail).mockReset();
  vi.mocked(api.bookReleasesSearch).mockReset();
  vi.mocked(api.bookGrabRelease).mockReset();
  vi.mocked(api.bookGrabs).mockReset();
  vi.mocked(api.setBookMonitored).mockReset();
  // Defaults: a loaded detail, empty search results.
  vi.mocked(api.bookDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.bookReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.bookGrabRelease).mockResolvedValue(grabDto());
  vi.mocked(api.bookGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.setBookMonitored).mockResolvedValue({ bookId: 'book-1', monitored: false });
});

describe('book pop-up (issue #591)', () => {
  it('shows the book, a link to its author, and whether it is in the library', async () => {
    renderDetail();

    const dialog = await screen.findByRole('dialog', { name: 'The Lightning Thief' });
    expect(dialog.querySelector('img')).toHaveAttribute('src', '/cover');
    expect(screen.getByRole('link', { name: 'Go to Rick Riordan' })).toHaveAttribute(
      'href',
      '/books/authors/author-1',
    );
    expect(screen.getByText('2005 book')).toBeVisible();
    expect(screen.getByText('1 edition')).toBeVisible();
    expect(screen.getByText('In your library')).toBeVisible();
  });

  it('says so when no edition has a file, and when it is not monitored', async () => {
    const { book } = detailFixture();
    vi.mocked(api.bookDetail).mockResolvedValue(
      detailFixture({
        book: { ...book, monitored: false },
        editions: [editionDto({ filePath: null, quality: null })],
      }),
    );
    renderDetail();
    expect(await screen.findByText('No file yet · Not monitored')).toBeVisible();
  });

  it.each([ADMIN, VIEWER])('lists each edition with its format, ISBN and file', async (user) => {
    const none = { isbn10: null, isbn13: null, format: null, filePath: null, quality: null };
    vi.mocked(api.bookDetail).mockResolvedValue(
      detailFixture({
        editions: [
          editionDto(),
          editionDto({ id: 'e2', isbn13: null, format: 'fb2', filePath: '/books/thief.fb2', quality: null }),
          editionDto({ ...none, id: 'e3' }),
        ],
      }),
    );
    renderDetail(user);

    const rows = await screen.findAllByRole('listitem');
    const editions = rows.filter((row) => screen.getByRole('tabpanel').contains(row));
    expect(editions.map((row) => [...row.querySelectorAll('p')].map((line) => line.textContent))).toEqual([
      ['EPUB', 'ISBN 9780345418265', '/data/media/books/rick-riordan/the-lightning-thief.epub'],
      // Quality profiles don't know this format.
      ['FB2 · Ungraded', 'ISBN 034541826X', '/books/thief.fb2'],
      ['Unknown format', 'No file'],
    ]);
  });

  it('offers to read the book, and each edition that the reader can open', async () => {
    const pdf = editionDto({ id: 'e2', format: 'pdf', quality: null });
    vi.mocked(api.bookDetail).mockResolvedValue(
      detailFixture({ editions: [editionDto(), pdf, editionDto({ id: 'e3', format: 'mobi' })] }),
    );
    vi.mocked(api.readingBook).mockResolvedValue({
      ...{ title: 'The Lightning Thief', author: 'Rick Riordan', place: null, fraction: null },
      editions: [
        { id: 'edition-1', format: 'epub' },
        { id: 'e2', format: 'pdf' },
      ],
      preferences: { theme: 'dark', font: 'serif', size: 20, layout: 'pages' },
    });
    vi.mocked(api.titleProgress).mockResolvedValue({
      ...{ positionMs: null, durationMs: null, place: 'epub:1:0:5', progress: 0.3, played: false },
      ...{ notInterested: false, hasFile: true },
    } as never);
    renderDetail(VIEWER);

    const main = await screen.findByRole('link', { name: 'Continue reading The Lightning Thief' });
    expect(main).toHaveAttribute('href', '/read/book-1');
    const links = within(screen.getByRole('tabpanel')).getAllByRole('link');
    expect(links.map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')])).toEqual([
      ['Read The Lightning Thief, EPUB', '/read/book-1?edition=edition-1'],
      ['Read The Lightning Thief, PDF · Ungraded', '/read/book-1?edition=e2'],
    ]);
  });

  it('says so when it has no editions', async () => {
    vi.mocked(api.bookDetail).mockResolvedValue(detailFixture({ editions: [] }));
    renderDetail();
    expect(await screen.findByText(/^No editions yet\./)).toBeVisible();
  });

  it.each([
    ['Ebooks', 'Ebooks, set on the author'],
    [null, 'Default profile, set on the author'],
  ])('says that the quality profile %s is set on the author', async (qualityProfileName, text) => {
    vi.mocked(api.bookDetail).mockResolvedValue(detailFixture({ qualityProfileName }));
    await openManage(VIEWER);
    expect(detailOf('Quality profile')).toHaveTextContent(text);
    expect(detailOf('Files')).toHaveTextContent('1 of 1 edition');
    expect(detailOf('OpenLibrary ID')).toHaveTextContent('OL26321W');
  });

  it('reports a book that does not exist', async () => {
    vi.mocked(api.bookDetail).mockRejectedValue(new ApiError(404, { error: 'not_found' }));
    const { onUnknown } = renderDetail();
    await waitFor(() => expect(onUnknown).toHaveBeenCalled());
  });
});

describe('book detail admin flows (issue #46)', () => {
  it('toggles book monitoring', async () => {
    const user = userEvent.setup();
    await openManage();

    const toggle = await screen.findByRole('switch', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(api.setBookMonitored).toHaveBeenCalledWith('book-1', false);
  });

  it('shows a management failure as inline text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setBookMonitored).mockRejectedValue(
      new ApiError(404, { error: 'book_not_found' }),
    );
    await openManage();

    await user.click(await screen.findByRole('switch', { name: 'Monitored' }));
    expect(await screen.findByText('This is no longer in your library.')).toBeInTheDocument();
  });

  it('hides the monitored toggle from non-admin users', async () => {
    await openManage(VIEWER);

    expect(screen.queryByRole('switch', { name: 'Monitored' })).not.toBeInTheDocument();
  });
});

describe('book release search (issue #46)', () => {
  it('searches with the author-and-title prefill', async () => {
    const user = userEvent.setup();
    await openManage();

    const input = screen.getByRole('searchbox', { name: 'Search releases' });
    expect(input).toHaveValue('Rick Riordan The Lightning Thief');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.bookReleasesSearch).toHaveBeenCalledWith('Rick Riordan The Lightning Thief', expect.any(String));
  });
});

describe('book grab capability (#176)', () => {
  /** One search result the panel renders — the grab target. */
  function searchWithOneRelease() {
    vi.mocked(api.bookReleasesSearch).mockResolvedValue({
      results: [
        {
          title: GRAB_RELEASE_TITLE,
          size: 2048,
          seeders: 4,
          leechers: 0,
          downloadUrl: GRAB_MAGNET,
          guid: 'guid-1',
          category: 7020,
        },
      ],
      errors: [],
    });
  }

  it('grabs a searched release with the book scope and refreshes the history', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    await openManage();

    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(await screen.findByRole('button', { name: /^Grab / }));

    expect(api.bookGrabRelease).toHaveBeenCalledWith({
      title: GRAB_RELEASE_TITLE,
      downloadUrl: GRAB_MAGNET,
      guid: 'guid-1',
      size: 2048,
      seeders: 4,
      category: 7020,
      bookId: 'book-1',
    });
    // The button confirms the grab, and the history query is scoped to
    // this book (the invalidation refires it).
    expect(await screen.findByRole('button', { name: /^Grabbed / })).toBeInTheDocument();
    expect(api.bookGrabs).toHaveBeenCalledWith('book-1');
  });

  it('renders the book grab history', async () => {
    vi.mocked(api.bookGrabs).mockResolvedValue({ grabs: [grabDto()] });
    await openManage();

    expect(await screen.findByRole('heading', { name: 'Grab history' })).toBeInTheDocument();
    expect(screen.getByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.getByText('Sent')).toBeInTheDocument();
  });

  it('shows a failed import reason on the history row', async () => {
    vi.mocked(api.bookGrabs).mockResolvedValue({
      grabs: [grabDto({ status: 'failed', reason: 'no_root_folder' })],
    });
    await openManage();

    expect(await screen.findByText(/^Import failed: there’s no media folder for this download’s category/)).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows a grab failure under the release row', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    vi.mocked(api.bookGrabRelease).mockRejectedValue(
      new ApiError(400, { error: 'not_grabbable' }),
    );
    await openManage();

    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    await user.click(screen.getByRole('button', { name: /^Grab / }));

    expect(await screen.findByText(/can’t go to a download client/)).toBeInTheDocument();
  });

  it('hides the grab button and history from non-admin users', async () => {
    const user = userEvent.setup();
    searchWithOneRelease();
    await openManage(VIEWER);

    // The search itself stays user-scoped; only the acquisition surface
    // is admin-only.
    await user.click(screen.getByRole('button', { name: 'Search releases' }));
    expect(await screen.findByText(GRAB_RELEASE_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Grab / })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Grab history' })).not.toBeInTheDocument();
    expect(api.bookGrabs).not.toHaveBeenCalled();
    expect(api.bookGrabRelease).not.toHaveBeenCalled();
  });
});