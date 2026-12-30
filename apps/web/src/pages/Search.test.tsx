import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
import type { SearchResponseDto, SearchTitleDto } from '@mediarr/shared';
import Search from './Search';
import Shell from './Shell';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { me: vi.fn(), moduleVisibility: vi.fn(), search: vi.fn() } };
});

function title(kind: SearchTitleDto['kind'], name: string, more: Partial<SearchTitleDto> = {}) {
  return {
    kind, id: `${kind}-1`, tmdbId: null, title: name, year: null, creator: null,
    artworkUrl: null, posterUrl: null, ...more,
  };
}

function found(...results: SearchTitleDto[]): SearchResponseDto {
  return { results, truncated: false };
}

/** The app around two ordinary pages, with real addresses and history. */
function renderApp(...addresses: string[]) {
  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: '/', element: <p>Home page</p> },
          { path: '/search', element: <Search /> },
          { path: '/movies', element: <Link to="/tv">On to TV</Link> },
          { path: '*', element: <p>Another page</p> },
        ],
      },
    ],
    { initialEntries: addresses },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  const address = () => router.state.location.pathname + router.state.location.search;
  return { user: userEvent.setup(), router, address };
}

const openSearch = () => screen.getByRole('button', { name: 'Search' });
const field = () => screen.queryByRole('textbox', { name: 'Search your library' });
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });

beforeEach(() => {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.search).mockReset();
  vi.mocked(api.search).mockResolvedValue(found(title('movie', 'Dune')));
});

describe('Library search (issue #588)', () => {
  it('takes the place of the page while typing, and brings it back when emptied', async () => {
    const { user, router, address } = renderApp('/', '/movies?view=wanted');
    await user.click(openSearch());
    await user.keyboard('dune');
    expect(await heading('Results for “dune”')).toBeVisible();
    expect(address()).toBe('/search?q=dune');
    await waitFor(() => expect(document.title).toBe('Search for “dune” · Mediarr'));
    // One search for the word, not one per letter.
    expect(vi.mocked(api.search).mock.calls.map(([q]) => q)).toEqual(['dune']);

    await user.keyboard(' two');
    expect(await heading('Results for “dune two”')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('link', { name: 'On to TV' })).toBeVisible();
    expect(address()).toBe('/movies?view=wanted');
    expect(field()).toBeNull();
    // The page itself, not a second copy of it on top of the search.
    await act(() => router.navigate(-1));
    expect(address()).toBe('/');
  });

  it('leaves the whole search with one Back', async () => {
    const { user, router, address } = renderApp('/movies');
    await user.click(openSearch());
    await user.keyboard('du');
    await heading('Results for “du”');
    await user.keyboard('ne');
    await heading('Results for “dune”');
    await act(() => router.navigate(-1));
    expect(address()).toBe('/movies');
    expect(field()).toHaveValue('');
    await act(() => router.navigate(1));
    expect(field()).toHaveValue('dune');
    expect(await heading('Results for “dune”')).toBeVisible();
  });

  it('opens from a link, with the field open, and goes home when emptied', async () => {
    const { user, address } = renderApp('/search?q=dune');
    expect(field()).toHaveValue('dune');
    expect(await screen.findByRole('region', { name: 'In your library' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByText('Home page')).toBeVisible();
    expect(address()).toBe('/');
    expect(field()).toHaveFocus();
  });

  it('never shows an older search under a newer one', async () => {
    const answers = new Map<string, (answer: SearchResponseDto) => void>();
    vi.mocked(api.search).mockImplementation(
      (q) => new Promise((resolve) => void answers.set(q, resolve)),
    );
    const { user } = renderApp('/');
    await user.click(openSearch());
    await user.keyboard('du');
    await heading('Results for “du”');
    await user.keyboard('ne');
    await heading('Results for “dune”');
    // A request starts just after its heading shows; an earlier answer would be lost.
    await waitFor(() => expect([...answers.keys()]).toEqual(['du', 'dune']));

    await act(async () => answers.get('dune')?.(found(title('movie', 'Dune'))));
    await act(async () => answers.get('du')?.(found(title('movie', 'Dumbo'))));
    expect(await screen.findByRole('link', { name: 'Dune Movie' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Dumbo Movie' })).toBeNull();
  });

  it('forgets half-typed text when a link is followed', async () => {
    const { user, address } = renderApp('/movies');
    await user.click(openSearch());
    await user.keyboard('du');
    await user.click(screen.getByRole('link', { name: 'On to TV' }));
    expect(field()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(address()).toBe('/tv');
    expect(api.search).not.toHaveBeenCalled();
  });

  it('searches at once on Enter and moves on to the results', async () => {
    const { user, address } = renderApp('/');
    await user.click(openSearch());
    await user.keyboard('dune{Enter}');
    expect(address()).toBe('/search?q=dune');
    expect(screen.getByRole('main')).toHaveFocus();
    await user.tab();
    expect(await screen.findByRole('link', { name: 'Dune Movie' })).toBeVisible();
  });

  it('shows every kind of title, each leading to its page', async () => {
    vi.mocked(api.search).mockResolvedValue(
      found(
        title('series', 'Space Patrol', { year: 1950 }),
        title('movie', 'A Trip to the Moon', { year: 1902 }),
        title('artist', 'Gustav Holst'),
        title('album', 'The Planets', { creator: 'Gustav Holst', year: 1918 }),
        title('author', 'H. G. Wells'),
        title('book', 'The War of the Worlds', { creator: 'H. G. Wells' }),
      ),
    );
    renderApp('/search?q=a');
    const row = within(await screen.findByRole('region', { name: 'In your library' }));
    const links = row.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/tv/series/series-1',
      '/movies/movie-1',
      '/music/artists/artist-1',
      '/music/albums/album-1',
      '/books/authors/author-1',
      '/books/books/book-1',
    ]);
    const names = [
      'Space Patrol 1950 series',
      'A Trip to the Moon 1902 movie',
      'Gustav Holst Artist',
      'The Planets Album Gustav Holst',
      'H. G. Wells Author',
      'The War of the Worlds Book H. G. Wells',
    ];
    links.forEach((link, index) => expect(link).toHaveAccessibleName(names[index]));
  });

  it('announces how many titles were found', async () => {
    renderApp('/search?q=dune');
    expect(await screen.findByText('1 title found for “dune”.')).toHaveAttribute('role', 'status');
  });

  it('keeps the status in the page while a search loads', async () => {
    let answer: (found: SearchResponseDto) => void = () => {};
    vi.mocked(api.search).mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    renderApp('/search?q=dune');
    await screen.findByText('Searching…');
    await waitFor(() => expect(api.search).toHaveBeenCalled());
    const status = screen.getAllByRole('status').find((element) => element.textContent === '');
    // jsdom applies no styles, so the class stands in for "rendered, but not seen".
    expect(status).toHaveClass('sr-only', { exact: true });

    await act(async () => answer(found(title('movie', 'Dune'))));
    await waitFor(() => expect(status).toHaveTextContent('1 title found for “dune”.'));
    expect(status).toBeInTheDocument();
  });

  it('says so when nothing matches, and when more match than fit', async () => {
    vi.mocked(api.search).mockImplementation(async (q) =>
      q === 'zzz' ? found() : { ...found(title('movie', 'Dune')), truncated: true },
    );
    const { router } = renderApp('/search?q=zzz');
    expect(await screen.findByText('Nothing in your library matches “zzz”.')).toBeVisible();
    expect(screen.queryByRole('region')).toBeNull();
    await act(() => router.navigate('/search?q=d'));
    expect(await screen.findByText(/^More titles match “d” than fit here\./)).toBeVisible();
  });

  it('can try again after a failure', async () => {
    vi.mocked(api.search).mockRejectedValueOnce(new Error('network down'));
    const { user } = renderApp('/search?q=dune');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not search your library.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Dune Movie' })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('explains itself without a search text', async () => {
    renderApp('/search');
    expect(await heading('Search')).toBeVisible();
    expect(screen.getByText(/^Type a title, an artist or an author/)).toBeVisible();
    expect(api.search).not.toHaveBeenCalled();
  });
});
