import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { MovieLibraryItemDto, MusicLibraryArtistDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import { BackToList } from '../components/ListLink';
import Books from './Books';
import Movies from './Movies';
import Music from './Music';
import Tv from './Tv';

/** Search and paging on every library, missing and wanted list (issue #395). */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      tvSeries: vi.fn(),
      tvMissing: vi.fn(),
      tvWanted: vi.fn(),
      tvCalendar: vi.fn(),
      movieLibrary: vi.fn(),
      movieMissing: vi.fn(),
      movieWanted: vi.fn(),
      musicLibrary: vi.fn(),
      musicAlbums: vi.fn(),
      musicMissing: vi.fn(),
      musicWanted: vi.fn(),
      booksLibrary: vi.fn(),
      books: vi.fn(),
      booksMissing: vi.fn(),
      bookWanted: vi.fn(),
    },
  };
});

function movie(n: number): MovieLibraryItemDto {
  return {
    id: `movie-${n}`,
    title: `Movie ${n}`,
    tmdbId: n,
    year: 2000,
    posterUrl: null,
    backdropUrl: null,
    backdropUrlLarge: null,
    monitored: true,
    qualityProfileId: null,
    qualityProfileName: null,
    filePath: null,
    released: true,
    quality: null,
  };
}

/** Three pages of movies: 60, 60 and 5. Searching for "5" finds one page of them. */
const MOVIES = Array.from({ length: 125 }, (_, index) => movie(index + 1));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.tvSeries).mockResolvedValue({ series: [], total: 0 });
  vi.mocked(api.tvMissing).mockResolvedValue({ episodes: [], total: 0 });
  vi.mocked(api.tvWanted).mockResolvedValue({ upgradeCandidates: [], upgradeCandidatesTotal: 0 });
  vi.mocked(api.tvCalendar).mockResolvedValue({ start: '', end: '', episodes: [] });
  vi.mocked(api.movieLibrary).mockImplementation(async ({ q = '', limit, offset = 0 }) => {
    const found = MOVIES.filter(({ title }) => title.includes(q));
    return { movies: found.slice(offset, offset + (limit ?? found.length)), total: found.length };
  });
  vi.mocked(api.movieMissing).mockResolvedValue({ movies: [], total: 120 });
  vi.mocked(api.movieWanted).mockResolvedValue({
    missing: [],
    missingTotal: 0,
    upgradeCandidates: [],
    upgradeCandidatesTotal: 120,
  });
  vi.mocked(api.musicLibrary).mockResolvedValue({ artists: [], total: 0 });
  vi.mocked(api.musicAlbums).mockResolvedValue({ albums: [], total: 0 });
  vi.mocked(api.musicMissing).mockResolvedValue({ albums: [], total: 0 });
  vi.mocked(api.musicWanted).mockResolvedValue({ upgradeCandidates: [], upgradeCandidatesTotal: 0 });
  vi.mocked(api.booksLibrary).mockResolvedValue({ authors: [], total: 0 });
  vi.mocked(api.books).mockResolvedValue({ books: [], total: 0 });
  vi.mocked(api.booksMissing).mockResolvedValue({ books: [], total: 0 });
  vi.mocked(api.bookWanted).mockResolvedValue({ upgradeCandidates: [], upgradeCandidatesTotal: 0 });
});

function Url() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="url">{pathname + search}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
    </>
  );
}

function renderAt(url: string, page: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/start', url]}>
          <Routes>
            <Route path="/list" element={page} />
            <Route path="/movies" element={page} />
            <Route path="/movies/:id" element={<p>Movie</p>} />
            <Route path="/music" element={page} />
            <Route path="/music/artists/:id" element={<BackToList to="/music" label="Back to Music">Music</BackToList>} />
            <Route path="/start" element={<p>Start</p>} />
          </Routes>
          <Url />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const url = () => screen.getByTestId('url').textContent;
const lastLibraryQuery = () => vi.mocked(api.movieLibrary).mock.lastCall?.[0];

describe('every list asks for the search and page in the URL', () => {
  it.each([
    ['TV series', <Tv />, '', () => api.tvSeries, 60],
    ['missing episodes', <Tv />, 'view=wanted&', () => api.tvMissing, 50],
    ['movies', <Movies />, '', () => api.movieLibrary, 60],
    ['missing movies', <Movies />, 'view=wanted&', () => api.movieMissing, 50],
    ['artists', <Music />, '', () => api.musicLibrary, 60],
    ['albums', <Music />, 'view=albums&', () => api.musicAlbums, 60],
    ['missing albums', <Music />, 'view=wanted&', () => api.musicMissing, 50],
    ['authors', <Books />, '', () => api.booksLibrary, 60],
    ['books', <Books />, 'view=books&', () => api.books, 60],
    ['missing books', <Books />, 'view=wanted&', () => api.booksMissing, 50],
  ])('%s', async (_name, page, view, load, limit) => {
    renderAt(`/list?${view}q=dune&page=2`, page);
    await waitFor(() =>
      expect(load()).toHaveBeenCalledWith({ q: 'dune', limit, offset: limit }),
    );
    expect(screen.getByRole('searchbox')).toHaveValue('dune');
  });
});

describe('search', () => {
  it('waits for a pause in typing, then starts at the first page of the matches', async () => {
    const user = renderAt('/movies?page=3', <Movies />);
    await screen.findByText('Movie 125');
    vi.mocked(api.movieLibrary).mockClear();

    await user.type(screen.getByRole('searchbox', { name: 'Search movies' }), ' Movie 12');
    await screen.findByText('Movie 12');
    await waitFor(() => expect(screen.queryByText('Movie 1')).toBeNull());

    expect(url()).toBe('/movies?q=Movie+12');
    expect(vi.mocked(api.movieLibrary).mock.calls).toEqual([
      [{ q: 'Movie 12', limit: 60, offset: 0 }],
    ]);
  });

  it('says so when nothing matches, and shows everything again once cleared', async () => {
    const user = renderAt('/movies?q=zzz', <Movies />);
    expect(await screen.findByText('Nothing matches “zzz”.')).toBeInTheDocument();

    await user.clear(screen.getByRole('searchbox'));
    expect(await screen.findByText('Movie 1')).toBeInTheDocument();
    expect(url()).toBe('/movies');
  });

  it('does not make Back undo the typing', async () => {
    const user = renderAt('/movies', <Movies />);
    await user.type(screen.getByRole('searchbox'), '125{Enter}');
    await waitFor(() => expect(url()).toBe('/movies?q=125'));

    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(url()).toBe('/start');
  });
});

describe('paging', () => {
  it('steps through the pages and stops at both ends', async () => {
    const user = renderAt('/movies', <Movies />);
    const pager = within(await screen.findByRole('navigation', { name: 'Movie pages' }));
    const previous = pager.getByRole('button', { name: 'Previous' });
    const next = pager.getByRole('button', { name: 'Next' });
    expect(pager.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(previous).toHaveAttribute('aria-disabled', 'true');

    await user.click(next);
    expect(await screen.findByText('Movie 61')).toBeInTheDocument();
    expect(screen.queryByText('Movie 60')).toBeNull();
    await user.click(next);
    expect(await screen.findByText('Movie 125')).toBeInTheDocument();
    expect(pager.getByText('Page 3 of 3')).toBeInTheDocument();
    // The last page keeps the focus on the button and ignores it.
    expect(next).toHaveAttribute('aria-disabled', 'true');
    expect(next).toHaveFocus();
    await user.click(next);
    expect(url()).toBe('/movies?page=3');
  });

  it('shows no pager when one page is enough', async () => {
    renderAt('/movies?q=125', <Movies />);
    expect(await screen.findByText('Movie 125')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it.each([
    ['episodes', <Tv />, () => api.tvWanted, () => api.tvMissing],
    ['tracks', <Music />, () => api.musicWanted, () => api.musicMissing],
    ['books', <Books />, () => api.bookWanted, () => api.booksMissing],
  ])('pages the better versions of %s apart from what is missing', async (_name, page, better, missing) => {
    renderAt('/list?view=wanted&q=a&upgradePage=2', page);
    await waitFor(() => expect(better()).toHaveBeenCalledWith({ q: 'a', limit: 50, offset: 50 }));
    expect(missing()).toHaveBeenLastCalledWith({ q: 'a', limit: 50, offset: 0 });
  });

  it('goes back a page with the Back button', async () => {
    const user = renderAt('/movies?page=2', <Movies />);
    await screen.findByText('Movie 61');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Movie 125');

    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(await screen.findByText('Movie 61')).toBeInTheDocument();
    expect(url()).toBe('/movies?page=2');
  });

  it('lands on the last page when the list has become shorter', async () => {
    renderAt('/movies?page=9', <Movies />);
    expect(await screen.findByText('Movie 125')).toBeInTheDocument();
    expect(url()).toBe('/movies?page=3');
  });

  it.each(['0', '-1', 'x', '1.5'])('reads page=%s as the first page', async (page) => {
    renderAt(`/movies?page=${page}`, <Movies />);
    expect(await screen.findByText('Movie 1')).toBeInTheDocument();
    expect(lastLibraryQuery()).toEqual({ limit: 60, offset: 0 });
  });

  it('pages the two wanted lists separately under one search', async () => {
    const user = renderAt('/movies?view=wanted&q=a', <Movies />);
    const upgrades = await screen.findByRole('navigation', { name: 'Better version pages' });
    await user.click(within(upgrades).getByRole('button', { name: 'Next' }));

    await waitFor(() =>
      expect(api.movieWanted).toHaveBeenLastCalledWith({ q: 'a', limit: 50, offset: 50 }),
    );
    expect(api.movieMissing).toHaveBeenLastCalledWith({ q: 'a', limit: 50, offset: 0 });
    expect(url()).toBe('/movies?view=wanted&q=a&upgradePage=2');
  });
});

describe('a list that fails to load', () => {
  it('loads with Try again', async () => {
    vi.mocked(api.movieLibrary).mockRejectedValueOnce(new Error('offline'));
    const user = renderAt('/movies', <Movies />);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Movie 1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows that it is trying again when it had loaded before, and asks only once', async () => {
    const user = renderAt('/movies', <Movies />);
    await user.click(await screen.findByRole('link', { name: /Movie 1\b/ }));
    vi.mocked(api.movieLibrary).mockRejectedValueOnce(new Error('offline'));
    await user.click(screen.getByText('Browser back'));
    const button = await screen.findByRole('button', { name: 'Try again' });

    let fail = (_error: Error) => {};
    vi.mocked(api.movieLibrary).mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    const calls = vi.mocked(api.movieLibrary).mock.calls.length;
    await user.click(button);
    await waitFor(() => expect(button).toHaveTextContent('Trying again…'));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    await user.click(button);
    expect(api.movieLibrary).toHaveBeenCalledTimes(calls + 1);

    fail(new Error('offline'));
    await waitFor(() => expect(button).toHaveTextContent('Try again'));
    expect(button).toHaveAttribute('aria-disabled', 'false');
    await user.click(button);
    expect(await screen.findByText('Movie 1')).toBeInTheDocument();
  });
});

describe('leaving a list and coming back', () => {
  it.each(['Browser back', 'Music'])('%s keeps the search and page', async (back) => {
    const artist: MusicLibraryArtistDto = {
      id: 'artist-61', artistMbid: null, name: 'Artist 61', sortName: null, artworkUrl: null,
      monitored: true, path: null, qualityProfileId: null, createdAt: '2026-12-13T00:00:00.000Z',
      albumCount: 1, missingCount: 0,
    };
    vi.mocked(api.musicLibrary).mockResolvedValue({ artists: [artist], total: 125 });
    const user = renderAt('/music?q=Artist&page=2', <Music />);
    await user.click(await screen.findByRole('link', { name: /Artist 61\b/ }));
    expect(url()).toBe('/music/artists/artist-61');

    await user.click(screen.getByText(back));
    expect(await screen.findByText('Artist 61')).toBeInTheDocument();
    expect(url()).toBe('/music?q=Artist&page=2');
    expect(screen.getByRole('searchbox')).toHaveValue('Artist');
  });

  it('starts another view without the search', async () => {
    const user = renderAt('/movies?q=a&page=2', <Movies />);
    await user.click(screen.getByRole('button', { name: 'Wanted' }));
    expect(url()).toBe('/movies?view=wanted');
    expect(screen.getByRole('searchbox')).toHaveValue('');
  });
});
