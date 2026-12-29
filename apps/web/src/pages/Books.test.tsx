import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { BookLibraryAuthorDto, BookListItemDto, BookWantedEditionDto, UserDto } from '@mediarr/shared';
import Books from './Books';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';

/** The book library and its Wanted view (issue #594); list-paging.test.tsx has search and paging. */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: { me: vi.fn(), wantedGets: vi.fn(), getWanted: vi.fn(), booksLibrary: vi.fn(), books: vi.fn(), booksMissing: vi.fn(), bookWanted: vi.fn() },
  };
});

const createdAt = '2026-12-15T00:00:00.000Z';

function author(overrides: Partial<BookLibraryAuthorDto> = {}): BookLibraryAuthorDto {
  return {
    id: 'author-1',
    authorKey: null,
    name: 'H. G. Wells',
    sortName: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    bookCount: 4,
    missingCount: 0,
    createdAt,
    ...overrides,
  };
}

function book(overrides: Partial<BookListItemDto> = {}): BookListItemDto {
  return {
    id: 'book-1',
    authorId: 'author-1',
    authorName: 'H. G. Wells',
    title: 'The Time Machine',
    workKey: null,
    year: 1895,
    monitored: true,
    coverUrl: null,
    hasFile: true,
    formats: ['epub'],
    missing: false,
    createdAt,
    ...overrides,
  };
}

function edition(overrides: Partial<BookWantedEditionDto> = {}): BookWantedEditionDto {
  return {
    id: 'edition-1',
    bookId: 'book-1',
    editionKey: null,
    isbn10: null,
    isbn13: null,
    format: 'pdf',
    mediaItemId: null,
    filePath: '/books/the-time-machine.pdf',
    quality: { format: 'pdf', gradedFrom: 'filename' },
    preferredQuality: { format: 'epub' },
    authorName: 'H. G. Wells',
    bookTitle: 'The Time Machine',
    coverUrl: null,
    ...overrides,
  };
}

function renderBooks(url = '/', role: UserDto['role'] = 'user') {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[url]}>
          <Books />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const tile = (name: RegExp) => screen.findByRole('link', { name });
const section = async (name: string) =>
  within((await screen.findByRole('heading', { name })).closest('section')!);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.booksLibrary).mockResolvedValue({ authors: [], total: 0 });
  vi.mocked(api.books).mockResolvedValue({ books: [], total: 0 });
  vi.mocked(api.booksMissing).mockResolvedValue({ books: [], total: 0 });
  vi.mocked(api.bookWanted).mockResolvedValue({ upgradeCandidates: [], upgradeCandidatesTotal: 0 });
});

describe('authors', () => {
  it.each([
    ['how many books there are', {}, '4 books'],
    ['how many are missing', { bookCount: 1, missingCount: 1 }, '1 book · 1 missing'],
    ['that they are not monitored', { monitored: false }, '4 books · Not monitored'],
  ])('say %s', async (_name, overrides, caption) => {
    vi.mocked(api.booksLibrary).mockResolvedValue({ authors: [author(overrides)], total: 1 });
    renderBooks();
    expect(await screen.findByText(caption)).toBeInTheDocument();
  });

  it('show their photo, or their initial without one, and open their page', async () => {
    vi.mocked(api.booksLibrary).mockResolvedValue({
      authors: [author({ authorKey: 'OL13066A' }), author({ id: 'author-2', name: 'Bram Stoker' })],
      total: 2,
    });
    renderBooks();
    const wells = await tile(/H\. G\. Wells/);
    expect(wells).toHaveAttribute('href', '/books/authors/author-1');
    expect(wells.querySelector('img')?.getAttribute('src')).toContain('OL13066A');
    const stoker = await tile(/Bram Stoker/);
    expect(stoker.querySelector('img')).toBeNull();
    expect(within(stoker).getByText('B')).toBeInTheDocument();
  });

  it('are none in an empty library', async () => {
    renderBooks();
    expect(await screen.findByText('No authors tracked yet.')).toBeInTheDocument();
  });

  it('announce a load failure', async () => {
    vi.mocked(api.booksLibrary).mockRejectedValue(new Error('offline'));
    renderBooks();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your authors.');
  });
});

describe('books', () => {
  it.each([
    ['their formats', { formats: ['epub', 'pdf'] }, 'H. G. Wells · EPUB, PDF'],
    ['that the format is unknown', { formats: [] }, 'H. G. Wells · Unknown format'],
    ['that they are missing', { hasFile: false, formats: [], missing: true }, 'H. G. Wells · Missing'],
    [
      'that nobody looks for a file',
      { hasFile: false, formats: [], monitored: false },
      'H. G. Wells · No files yet · Not monitored',
    ],
  ] satisfies [string, Partial<BookListItemDto>, string][])('say %s', async (_name, overrides, caption) => {
    vi.mocked(api.books).mockResolvedValue({ books: [book(overrides)], total: 1 });
    renderBooks('/?view=books');
    expect(await screen.findByText(caption)).toBeInTheDocument();
  });

  it('open behind their own button', async () => {
    vi.mocked(api.books).mockResolvedValue({ books: [book()], total: 1 });
    const user = renderBooks();
    await user.click(screen.getByRole('button', { name: 'Books' }));
    expect(await tile(/The Time Machine/)).toHaveAttribute('href', '/books/books/book-1');
  });
});

describe('wanted books', () => {
  it('lists the missing ones and the better versions, each with its count', async () => {
    vi.mocked(api.booksMissing).mockResolvedValue({
      books: [book({ id: 'book-2', title: 'The Invisible Man', hasFile: false, formats: [], missing: true })],
      total: 1,
    });
    vi.mocked(api.bookWanted).mockResolvedValue({
      upgradeCandidates: [edition(), edition({ id: 'edition-2', isbn13: '9780000000019' })],
      upgradeCandidatesTotal: 2,
    });
    const user = renderBooks();
    await user.click(screen.getByRole('button', { name: 'Wanted' }));

    const missing = await section('Missing, 1');
    expect(missing.getByRole('link', { name: 'The Invisible Man' })).toHaveAttribute('href', '/books/books/book-2');
    expect(missing.getByText('H. G. Wells')).toBeInTheDocument();

    const upgrades = await section('Better version available, 2');
    expect(upgrades.getAllByRole('link', { name: 'The Time Machine' })[0]).toHaveAttribute('href', '/books/books/book-1');
    expect(upgrades.getByText('H. G. Wells. You have PDF, your profile prefers EPUB.')).toBeInTheDocument();
    expect(
      upgrades.getByText('H. G. Wells, ISBN 9780000000019. You have PDF, your profile prefers EPUB.'),
    ).toBeInTheDocument();
  });

  it('says when nothing is wanted', async () => {
    renderBooks('/?view=wanted');
    expect(await screen.findByText(/^Nothing is missing/)).toBeInTheDocument();
    expect(await screen.findByText(/^Nothing to upgrade/)).toBeInTheDocument();
  });

  it('keeps one list when the other fails', async () => {
    vi.mocked(api.booksMissing).mockRejectedValue(new Error('offline'));
    renderBooks('/?view=wanted');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the missing books.');
    expect(await screen.findByText(/^Nothing to upgrade/)).toBeInTheDocument();
  });
});
