import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AuthorDetail from './AuthorDetail';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import type {
  BookLibraryBookDto,
  BookLibraryDetailDto,
  BookQualityProfileDto,
  UserDto,
} from '@mediarr/shared';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      bookAuthorDetail: vi.fn(),
      bookReleasesSearch: vi.fn(),
      setAuthorMonitored: vi.fn(),
      setAuthorQualityProfile: vi.fn(),
      bookQualityProfiles: vi.fn(),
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

const PROFILE: BookQualityProfileDto = {
  id: 'qp-1',
  name: 'Ebooks',
  isDefault: false,
  qualities: [{ format: 'epub' }],
  upgradeAllowed: true,
  createdAt: '2026-12-15T00:00:00.000Z',
};

function bookDto(overrides: Partial<BookLibraryBookDto> = {}): BookLibraryBookDto {
  return {
    id: 'book-1',
    authorId: 'author-1',
    title: 'The Lightning Thief',
    workKey: 'OL26321W',
    year: 2005,
    monitored: true,
    coverUrl: null,
    hasFile: true,
    formats: ['epub'],
    missing: false,
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function detailFixture(
  overrides: Partial<BookLibraryDetailDto> = {},
): BookLibraryDetailDto {
  return {
    author: {
      id: 'author-1',
      authorKey: 'OL26320A',
      name: 'Rick Riordan',
      sortName: 'Riordan, Rick',
      monitored: true,
      path: '/data/media/books/rick-riordan',
      qualityProfileId: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    },
    books: [bookDto()],
    ...overrides,
  };
}

function renderDetail(user: UserDto = ADMIN) {
  vi.mocked(api.me).mockResolvedValue({ user });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/books/authors/author-1']}>
          <Routes>
            <Route path="/books/authors/:id" element={<AuthorDetail />} />
            <Route path="/books" element={<p>Books grid</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset();
  vi.mocked(api.bookAuthorDetail).mockReset();
  vi.mocked(api.bookReleasesSearch).mockReset();
  vi.mocked(api.setAuthorMonitored).mockReset();
  vi.mocked(api.setAuthorQualityProfile).mockReset();
  vi.mocked(api.bookQualityProfiles).mockReset();
  // Defaults: a loaded detail, empty profile list and search results.
  vi.mocked(api.bookAuthorDetail).mockResolvedValue(detailFixture());
  vi.mocked(api.bookReleasesSearch).mockResolvedValue({ results: [], errors: [] });
  vi.mocked(api.bookQualityProfiles).mockResolvedValue([]);
  vi.mocked(api.setAuthorMonitored).mockResolvedValue({ authorId: 'author-1', monitored: false });
  vi.mocked(api.setAuthorQualityProfile).mockResolvedValue({
    authorId: 'author-1',
    profileId: null,
  });
});

describe('author detail page (#594)', () => {
  it('renders the author header with OpenLibrary key, path and book count', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Rick Riordan' })).toBeInTheDocument();
    expect(screen.getByText('1 book')).toBeInTheDocument();
    expect(screen.getByText('OL26320A')).toBeInTheDocument();
    expect(screen.getByText('/data/media/books/rick-riordan')).toBeInTheDocument();
  });

  it('links books to the book detail route and back to the grid', async () => {
    renderDetail();

    const bookLink = await screen.findByRole('link', { name: /The Lightning Thief/ });
    expect(bookLink).toHaveAttribute('href', '/books/books/book-1');
    expect(bookLink).toHaveTextContent('2005 · EPUB');
    expect(screen.getByRole('link', { name: 'Back to Books' })).toHaveAttribute(
      'href',
      '/books',
    );
  });

  it('counts the missing books', async () => {
    vi.mocked(api.bookAuthorDetail).mockResolvedValue(
      detailFixture({ books: [bookDto(), bookDto({ id: 'book-2', hasFile: false, missing: true })] }),
    );
    renderDetail();
    expect(await screen.findByText('2 books · 1 missing')).toBeInTheDocument();
  });

  it('shows the empty-books state', async () => {
    vi.mocked(api.bookAuthorDetail).mockResolvedValue(detailFixture({ books: [] }));
    renderDetail();

    expect(
      await screen.findByText('No books yet. They arrive with the next library import.'),
    ).toBeInTheDocument();
  });

  it.each([404, 400])('shows the "not found" page for a %i answer', async (status) => {
    vi.mocked(api.bookAuthorDetail).mockRejectedValue(new ApiError(status, { error: 'not_found' }));
    renderDetail();
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('can try again after any other failure', async () => {
    vi.mocked(api.bookAuthorDetail).mockRejectedValueOnce(new Error('offline'));
    renderDetail();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the author.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Rick Riordan' })).toBeInTheDocument();
  });
});

describe('author detail admin flows (#594)', () => {
  it('toggles author monitoring', async () => {
    const user = userEvent.setup();
    renderDetail();

    const toggle = await screen.findByRole('switch', { name: 'Monitored' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(api.setAuthorMonitored).toHaveBeenCalledWith('author-1', false);
  });

  it('keeps showing the new value until the author has loaded again', async () => {
    const user = userEvent.setup();
    renderDetail();
    const toggle = await screen.findByRole('switch', { name: 'Monitored' });
    vi.mocked(api.bookAuthorDetail).mockReturnValue(new Promise(() => {}));
    await user.click(toggle);
    await vi.waitFor(() => expect(api.bookAuthorDetail).toHaveBeenCalledTimes(2));
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeDisabled();
  });

  it('assigns a quality profile and resets to the default', async () => {
    const user = userEvent.setup();
    vi.mocked(api.bookQualityProfiles).mockResolvedValue([PROFILE]);
    renderDetail();

    const select = await screen.findByRole('combobox', { name: 'Quality profile' });
    expect(select).toHaveAccessibleDescription(
      'The quality profile covers all of this author’s books.',
    );
    // The select stays disabled until the profile list lands — wait for an
    // option before interacting.
    await screen.findByRole('option', { name: 'Ebooks' });
    await user.selectOptions(select, 'qp-1');
    expect(api.setAuthorQualityProfile).toHaveBeenCalledWith('author-1', 'qp-1');

    await user.selectOptions(select, '');
    expect(api.setAuthorQualityProfile).toHaveBeenCalledWith('author-1', null);
  });

  it('shows a management failure as inline text', async () => {
    const user = userEvent.setup();
    vi.mocked(api.setAuthorMonitored).mockRejectedValue(
      new ApiError(404, { error: 'author_not_found' }),
    );
    renderDetail();

    await user.click(await screen.findByRole('switch', { name: 'Monitored' }));
    expect(await screen.findByText('This is no longer in your library.')).toBeInTheDocument();
  });

  it('hides the management controls from non-admin users', async () => {
    renderDetail(VIEWER);

    expect(await screen.findByRole('heading', { name: 'Rick Riordan' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Monitored' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Quality profile' })).not.toBeInTheDocument();
  });
});

describe('author release search (#594)', () => {
  it('searches with the author name prefilled', async () => {
    const user = userEvent.setup();
    vi.mocked(api.bookReleasesSearch).mockResolvedValue({
      results: [
        {
          guid: 'r1',
          title: 'Rick Riordan - The Lightning Thief (2005) [EPUB]',
          size: 3_145_728,
          seeders: 7,
          leechers: null,
          category: 7020,
          downloadUrl: 'https://example.invalid/nzb',
        },
      ],
      errors: [],
    });
    renderDetail();

    const input = await screen.findByRole('searchbox', { name: 'Search releases' });
    expect(input).toHaveValue('Rick Riordan');
    await user.click(screen.getByRole('button', { name: 'Search releases' }));

    expect(api.bookReleasesSearch).toHaveBeenCalledWith('Rick Riordan');
    expect(
      await screen.findByText('Rick Riordan - The Lightning Thief (2005) [EPUB]'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Download / })).toHaveAttribute(
      'href',
      'https://example.invalid/nzb',
    );
    expect(screen.queryByRole('button', { name: /^Grab/ })).not.toBeInTheDocument();
  });

  it('says where an admin can grab a release, and only to an admin', async () => {
    const { unmount } = renderDetail();
    expect(await screen.findByText(/To grab a release, open a book/)).toBeInTheDocument();
    unmount();

    renderDetail(VIEWER);
    expect(await screen.findByText(/Download saves a release/)).toBeInTheDocument();
    expect(screen.queryByText(/To grab a release/)).not.toBeInTheDocument();
  });
});
