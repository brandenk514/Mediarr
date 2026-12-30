import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoverTitleDetailDto, UserDto, WatchlistTitle, WatchlistTitleDto } from '@mediarr/shared';
import { AccountMenu } from '../components/AccountMenu';
import { DiscoverTile } from '../components/DiscoverTile';
import { LibraryTile } from '../components/LibraryTile';
import { ToastOutlet, ToastProvider } from '../components/Toast';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import DiscoverTitle from './DiscoverTitle';
import MovieDetail from './MovieDetail';
import Watchlist from './Watchlist';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      moduleVisibility: vi.fn(),
      requests: vi.fn(),
      createRequest: vi.fn(),
      progressLookup: vi.fn(),
      titleProgress: vi.fn(),
      wantedGets: vi.fn(),
      movieLibraryDetail: vi.fn(),
      discoverTitle: vi.fn(),
      watchlist: vi.fn(),
      watchlistIds: vi.fn(),
      addToWatchlist: vi.fn(),
      removeFromWatchlist: vi.fn(),
      undoWatchlistRemoval: vi.fn(),
    },
  };
});

/** What the server holds. */
let saved: WatchlistTitleDto[];
let removed: WatchlistTitleDto[];

function savedTitle(title: string, tmdbId: number, more: Partial<WatchlistTitleDto> = {}): WatchlistTitleDto {
  return {
    ...{ module: 'movies', tmdbId, title, year: 1927, releaseDate: '1927-09-23' },
    ...{ posterUrl: null, backdropUrl: null, libraryStatus: 'not_in_library', libraryId: null },
    ...more,
  };
}
const SUNRISE = savedTitle('Sunrise', 1);
const NOSFERATU = savedTitle('Nosferatu', 2, { libraryStatus: 'available', libraryId: 'n', year: 1922 });
const DECOY = savedTitle('Decoy', 1, { module: 'tv', year: 1957 });

const isSame = (a: WatchlistTitle) => (b: WatchlistTitle) =>
  a.module === b.module && a.tmdbId === b.tmdbId;

beforeEach(() => {
  vi.resetAllMocks();
  saved = [];
  removed = [];
  const user: UserDto = { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' };
  vi.mocked(api.me).mockResolvedValue({ user });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.requests).mockResolvedValue({ requests: [], total: 0 });
  vi.mocked(api.progressLookup).mockResolvedValue({ titles: [] });
  vi.mocked(api.wantedGets).mockResolvedValue({ items: [] });
  vi.mocked(api.watchlistIds).mockImplementation(async () => ({ titles: [...saved] }));
  vi.mocked(api.watchlist).mockImplementation(async ({ q = '' }) => {
    const titles = saved.filter(({ title }) => title.toLowerCase().includes(q.toLowerCase()));
    return { titles, total: titles.length };
  });
  vi.mocked(api.addToWatchlist).mockImplementation(async (title) => {
    const added = !saved.some(isSame(title));
    if (added) saved = [savedTitle('Added', title.tmdbId, { module: title.module }), ...saved];
    return { added };
  });
  vi.mocked(api.removeFromWatchlist).mockImplementation(async (title) => {
    removed = saved;
    saved = saved.filter((one) => !isSame(title)(one));
    return { undoId: 'undo-1' };
  });
  vi.mocked(api.undoWatchlistRemoval).mockImplementation(async () => {
    saved = removed;
  });
});

function show(page: React.ReactNode, path = '/') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider>
            <main tabIndex={-1}>{page}</main>
            <ToastOutlet isPage />
          </ToastProvider>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const tile = (tmdbId: number | null, kind: 'movie' | 'series' = 'movie') => (
  <LibraryTile
    {...{ id: 'x', kind, tmdbId, shape: 'wide' as const, title: 'Metropolis', artwork: null, to: '/movies/x' }}
  />
);
const said = (text: string) =>
  waitFor(() => expect(screen.getAllByRole('status').at(-1)).toHaveTextContent(text));

describe('the button on a cover (#533)', () => {
  it('adds the title, says so, and takes it off again', async () => {
    const user = show(tile(7));
    await user.click(await screen.findByRole('button', { name: 'Add Metropolis to your watchlist' }));
    expect(api.addToWatchlist).toHaveBeenCalledWith({ module: 'movies', tmdbId: 7 });
    await said('Metropolis added to your watchlist.');
    await user.click(await screen.findByRole('button', { name: 'Remove Metropolis from your watchlist' }));
    expect(api.removeFromWatchlist).toHaveBeenCalledWith({ module: 'movies', tmdbId: 7 });
    await said('Metropolis removed from your watchlist.');
    expect(await screen.findByRole('button', { name: 'Add Metropolis to your watchlist' })).toBeVisible();
  });

  it('shows on hover until the title is on the list, and then stays', async () => {
    saved = [savedTitle('Metropolis', 7)];
    show(
      <>
        {tile(7)}
        {tile(7, 'series')}
      </>,
    );
    // The series with the same number is another title.
    const add = await screen.findByRole('button', { name: /^Add/ });
    expect(add.className).toContain('not-group-hover/tile:opacity-0');
    expect(screen.getByRole('button', { name: /^Remove/ }).className).not.toContain('opacity-0');
  });

  it('can undo adding', async () => {
    const user = show(tile(7));
    await user.click(await screen.findByRole('button', { name: /^Add/ }));
    await user.click(await screen.findByRole('button', { name: /^Undo/ }));
    await said('Undone.');
    expect(saved).toEqual([]);
    expect(screen.getByRole('button', { name: /^Add/ })).toBeVisible();
  });

  it('offers no Undo for a title that got on the list elsewhere', async () => {
    const user = show(tile(7));
    const add = await screen.findByRole('button', { name: /^Add/ });
    saved = [savedTitle('Metropolis', 7)];
    await user.click(add);
    await said('Metropolis added to your watchlist.');
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
    expect(await screen.findByRole('button', { name: /^Remove/ })).toBeVisible();
  });

  it('lets a tap through to the cover until the button shows', async () => {
    show(tile(7));
    const add = await screen.findByRole('button', { name: /^Add/ });
    // jsdom has no layout: what is around the button must not catch the tap.
    expect(add.parentElement).toHaveClass('pointer-events-none');
    expect(add).toHaveClass('pointer-events-auto');
    expect(add.className).toContain('not-group-hover/tile:pointer-events-none');
  });

  it('is not there for a title without a match', async () => {
    show(
      <>
        {tile(null)}
        {tile(7)}
      </>,
    );
    await screen.findByRole('button', { name: /^Add/ });
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('is on a title of Discover, next to its Request button', async () => {
    const title = {
      ...{ type: 'series' as const, tmdbId: 1, title: 'Decoy', status: 'not_in_library' as const },
      ...{ libraryId: null, posterUrl: null, backdropUrl: null, releaseDate: null, score: null },
    };
    const user = show(<DiscoverTile title={title} />);
    await user.click(await screen.findByRole('button', { name: 'Add Decoy to your watchlist' }));
    expect(api.addToWatchlist).toHaveBeenCalledWith({ module: 'tv', tmdbId: 1 });
    expect(await screen.findByRole('button', { name: 'Request Decoy' })).toBeVisible();
    expect(api.createRequest).not.toHaveBeenCalled();
  });

  it('says why a title could not be added', async () => {
    const user = show(tile(7));
    for (const [code, text] of [
      ['watchlist_full', 'Your watchlist is full. It can hold 1000 titles.'],
      ['provider_not_configured', 'only titles in your library can be added'],
      ['timeout', 'TMDB did not answer.'],
    ] as const) {
      vi.mocked(api.addToWatchlist).mockRejectedValueOnce(new ApiError(409, { error: code }));
      await user.click(await screen.findByRole('button', { name: /^Add/ }));
      await said(text);
    }
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });
});

describe('the button in a pop-up (#533)', () => {
  it('is there for a movie of the library without a file', async () => {
    vi.mocked(api.movieLibraryDetail).mockResolvedValue({
      ...{ id: 'm1', title: 'Metropolis', year: 1927, tmdbId: 7, overview: null, monitored: true },
      ...{ filePath: null, mediaItemId: null, quality: null, collectionName: null },
    } as unknown as Awaited<ReturnType<typeof api.movieLibraryDetail>>);
    const user = show(
      <Routes>
        <Route path="/movies/:id" element={<MovieDetail onUnknown={() => {}} />} />
      </Routes>,
      '/movies/m1',
    );
    const button = await screen.findByRole('button', { name: 'Watchlist' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await user.click(button);
    expect(await screen.findByRole('button', { name: 'On your watchlist' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('is there for a title that is not in the library', async () => {
    vi.mocked(api.discoverTitle).mockResolvedValue({
      ...{ type: 'series', tmdbId: 1, title: 'Decoy', status: 'not_in_library', libraryId: null },
      ...{ overview: null, posterUrl: null, backdropUrl: null, backdropUrlLarge: null },
      ...{ releaseDate: null, score: null, genres: [], runtimeMinutes: null, seasonCount: 1 },
      ...{ trailerUrl: null, seasons: [], cast: [], makers: [], collection: null },
      ...{ recommendations: [], similar: [], studios: [], networks: [], keywords: [] },
    } as DiscoverTitleDetailDto);
    saved = [DECOY];
    show(
      <Routes>
        <Route path="/discover/series/:id" element={<DiscoverTitle type="series" onUnknown={() => {}} />} />
      </Routes>,
      '/discover/series/1',
    );
    expect(await screen.findByRole('button', { name: 'On your watchlist' })).toBeVisible();
  });
});

describe('the Watchlist page (#533)', () => {
  it('shows each title with what the library has of it', async () => {
    const coming = savedTitle('The Glass Harbor', 9, { releaseDate: '2999-01-15', year: 2999 });
    saved = [SUNRISE, NOSFERATU, DECOY, coming];
    show(<Watchlist />);
    const links = await screen.findAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/discover/movie/1',
      '/movies/n',
      '/discover/series/1',
      '/discover/movie/9',
    ]);
    expect(screen.getByText('1957 series')).toBeVisible();
    expect(screen.getByText(/January 15, 2999|Jan 15, 2999/)).toBeVisible();
    expect(screen.getByText('In your library')).toBeVisible();
    expect(await screen.findByRole('button', { name: 'Request Sunrise' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Request Nosferatu' })).toBeNull();
  });

  it('takes a title off by keyboard, and brings it and the focus back with Undo', async () => {
    saved = [SUNRISE, NOSFERATU];
    const user = show(<Watchlist />);
    const button = await screen.findByRole('button', { name: 'Remove Sunrise from your watchlist' });
    act(() => button.focus());
    await user.keyboard('{Enter}');
    const undo = await screen.findByRole('button', { name: 'Undo: Sunrise removed from your watchlist.' });
    expect(undo).toHaveFocus();
    await waitFor(() => expect(button).not.toBeInTheDocument());
    await user.keyboard('{Enter}');
    expect(api.undoWatchlistRemoval).toHaveBeenCalledWith('undo-1');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove Sunrise from your watchlist' })).toHaveFocus(),
    );
  });

  it('takes off only one title with a double click', async () => {
    saved = [SUNRISE, NOSFERATU];
    const user = show(<Watchlist />);
    const button = await screen.findByRole('button', { name: /^Remove Sunrise/ });
    await user.click(button);
    await waitFor(() => expect(button).not.toBeInTheDocument());
    // By then, the next title is under the pointer.
    fireEvent.click(screen.getByRole('button', { name: /^Remove Nosferatu/ }), { detail: 2 });
    expect(api.removeFromWatchlist).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /^Remove Nosferatu/ }));
    expect(api.removeFromWatchlist).toHaveBeenCalledTimes(2);
  });

  it('shows the way to Discover once it is empty', async () => {
    saved = [SUNRISE];
    const user = show(<Watchlist />);
    await user.click(await screen.findByRole('button', { name: /^Remove Sunrise/ }));
    expect(await screen.findByText(/Nothing is on your watchlist yet/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to Discover' })).toHaveAttribute('href', '/discover');
    expect(screen.queryByRole('search')).toBeNull();
  });

  it('can be searched', async () => {
    saved = [SUNRISE, NOSFERATU];
    const user = show(<Watchlist />);
    const search = within(await screen.findByRole('search'));
    await user.type(search.getByRole('searchbox'), 'nos');
    await waitFor(() => expect(screen.queryByText('Sunrise')).toBeNull());
    expect(screen.getByText('Nosferatu')).toBeVisible();
    await user.type(search.getByRole('searchbox'), 'x');
    expect(await screen.findByText('Nothing matches “nosx”.')).toBeVisible();
  });

  it('opens from the account menu', async () => {
    const account = { id: 'u1', username: 'sam', role: 'user' as const, createdAt: '' };
    const user = show(<AccountMenu user={account} onSignOut={() => {}} />);
    await user.click(await screen.findByRole('button', { name: /sam/ }));
    expect(screen.getByRole('link', { name: 'Watchlist' })).toHaveAttribute('href', '/watchlist');
  });
});
