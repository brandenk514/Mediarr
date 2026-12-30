import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MovieLibraryDetailDto, MovieLibraryItemDto, TvSeriesListItemDto } from '@mediarr/shared';
import App from '../App';
import { TitleLink } from '../components/TitleLink';
import { api, ApiError } from '../lib/api';

/** A title over its page: addresses, history, focus and the tab's title (#589). */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      moduleVisibility: vi.fn(),
      home: vi.fn(),
      search: vi.fn(),
      tvSeries: vi.fn(),
      tvSeriesSummary: vi.fn(),
      tvSeriesSeason: vi.fn(),
      tvSeriesGrabs: vi.fn(),
      qualityProfiles: vi.fn(),
      musicLibrary: vi.fn(),
      musicArtistDetail: vi.fn(),
      musicAlbumDetail: vi.fn(),
      musicWanted: vi.fn(),
      booksLibrary: vi.fn(),
      bookAuthorDetail: vi.fn(),
      bookDetail: vi.fn(),
      bookWanted: vi.fn(),
      movieLibrary: vi.fn(),
      movieLibraryDetail: vi.fn(),
      movieGrabs: vi.fn(),
      movieQualityProfiles: vi.fn(),
      wantedGets: vi.fn(),
      removeMovie: vi.fn(),
      removeSeries: vi.fn(),
    },
  };
});

// No title links to another one yet, so the release search of "Dune" holds
// such a link here.
vi.mock('./ReleaseSearchPanel', () => ({
  ReleaseSearchPanel: ({ initialQuery }: { initialQuery: string }) =>
    initialQuery === 'Dune' ? <TitleLink to="/movies/heat">On to Heat</TitleLink> : null,
}));

function item(id: string, title: string): MovieLibraryItemDto {
  return {
    id, title, tmdbId: 1, year: 2000, posterUrl: null, backdropUrl: null, backdropUrlLarge: null,
    monitored: true, qualityProfileId: null, qualityProfileName: null, filePath: null, released: true, quality: null,
  };
}

const MOVIES = [item('dune', 'Dune'), item('heat', 'Heat')];

function openAt(address: string) {
  // Something of ours to go back to, whatever the test before left behind.
  window.history.pushState(null, '', '/settings');
  window.history.pushState(null, '', address);
  render(<App />);
  return userEvent.setup();
}

const address = () => window.location.pathname + window.location.search;
const popUp = (name: string) => screen.findByRole('dialog', { name });
const noPopUp = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const movieLink = (name: RegExp) => screen.findByRole('link', { name });
const back = () => act(() => window.history.back());

beforeEach(() => {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.movieLibrary).mockReset();
  vi.mocked(api.movieLibrary).mockImplementation(async ({ q = '' }) => {
    const movies = MOVIES.filter(({ title }) => title.toLowerCase().includes(q));
    return { movies, total: movies.length };
  });
  vi.mocked(api.movieLibraryDetail).mockImplementation(async (id) => {
    const found = MOVIES.find((movie) => movie.id === id);
    if (!found) throw new ApiError(404, { error: 'not_found' });
    return {
      ...found, sortTitle: null, overview: null, path: null, mediaItemId: null,
      createdAt: '2026-01-01T00:00:00.000Z', collectionId: null, collectionName: null, collectionMonitored: null,
    } as MovieLibraryDetailDto;
  });
});

describe('a title opened from a list', () => {
  it.each([
    ['Close', (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Close' }))],
    ['Escape, even twice', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}{Escape}')],
    ['Back', back],
  ])('lies over that list, which %s brings back untouched', async (_name, close) => {
    const user = openAt('/movies?q=dune');
    const link = await movieLink(/Dune/);
    await user.click(link);

    expect((await popUp('Dune')).contains(document.activeElement)).toBe(true);
    expect(address()).toBe('/movies/dune');
    await waitFor(() => expect(document.title).toBe('Dune · Mediarr'));
    // The very same list, not a new one.
    expect(link).toBeInTheDocument();

    await close(user);
    await noPopUp();
    expect(address()).toBe('/movies?q=dune');
    await waitFor(() => expect(document.title).toBe('Movies · Mediarr'));
    expect(link).toHaveFocus();
  });

  it('opens once for a double click', async () => {
    const user = openAt('/movies');
    await user.dblClick(await movieLink(/Dune/));
    await popUp('Dune');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(address()).toBe('/movies'));
    await noPopUp();
  });

  it('opens once for Enter pressed twice before it shows', async () => {
    const user = openAt('/movies');
    const link = await movieLink(/Dune/);
    // Clicks from the keyboard don't count up. Both land before React renders.
    act(() => {
      link.click();
      link.click();
    });
    await popUp('Dune');
    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe('/movies');
  });

  it('can be closed again when the same title lies before it in the history', async () => {
    const page = { pathname: '/movies', search: '', hash: '', state: null, key: 'list' };
    const entry = (key: string) => ({ usr: { page, steps: 1 }, key });
    window.history.pushState(null, '', '/movies');
    window.history.pushState(entry('first'), '', '/movies/dune');
    window.history.pushState(entry('second'), '', '/movies/dune');
    render(<App />);
    const user = userEvent.setup();
    await popUp('Dune');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(window.history.state).toMatchObject({ key: 'first' }));
    await popUp('Dune');
    // The router renders the entry a moment after the address changes.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe('/movies');
  });

  it('comes back with Forward', async () => {
    const user = openAt('/movies');
    await user.click(await movieLink(/Dune/));
    await popUp('Dune');
    await back();
    await noPopUp();
    act(() => window.history.forward());
    await popUp('Dune');
    expect(screen.getByRole('link', { name: /^Heat/, hidden: true })).toBeInTheDocument();
  });

  it('leaves the address alone while the list below still has a search to start', async () => {
    const user = openAt('/movies');
    const link = await movieLink(/Dune/);
    await user.type(screen.getByRole('searchbox'), 'du');
    await user.click(link);
    await popUp('Dune');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(address()).toBe('/movies/dune');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(address()).toBe('/movies?q=du'));
  });

  it('keeps the library search below it, and drops half-typed text', async () => {
    vi.mocked(api.search).mockResolvedValue({
      results: [
        { kind: 'movie', id: 'dune', tmdbId: null, title: 'Dune', year: 2000, creator: null, artworkUrl: null, posterUrl: null },
      ],
      truncated: false,
    });
    const user = openAt('/search?q=dune');
    const link = await movieLink(/Dune/);
    await user.type(screen.getByRole('textbox', { name: 'Search your library' }), ' two');
    await user.click(link);
    await popUp('Dune');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(address()).toBe('/movies/dune');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(address()).toBe('/search?q=dune'));
    expect(screen.getByRole('textbox', { name: 'Search your library' })).toHaveValue('dune');
  });
});

describe('a title opened directly', () => {
  it('lies over its library, and closing it stays there', async () => {
    const user = openAt('/movies/dune');
    await popUp('Dune');
    expect(await screen.findByRole('link', { name: /^Heat/, hidden: true })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe('/movies');
    // In place of the title, so Back does not open it again.
    await back();
    await waitFor(() => expect(address()).toBe('/settings/general'));
  });

  it('shows the "not found" page when there is no such title', async () => {
    openAt('/movies/nothing');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(address()).toBe('/movies/nothing');
    await waitFor(() => expect(document.title).toBe('Page not found · Mediarr'));
  });
});

describe('a series', () => {
  const HOLMES: TvSeriesListItemDto = {
    id: 'holmes', title: 'Sherlock Holmes', tmdbId: 1, monitored: true, qualityProfileId: null,
    qualityProfileName: null, posterUrl: null, backdropUrl: null, backdropUrlLarge: null,
    status: null, network: null, firstAiredAt: null,
    stats: { total: 0, aired: 0, withFile: 0, missing: 0 }, bestQuality: null,
  };

  beforeEach(() => {
    vi.mocked(api.tvSeries).mockResolvedValue({ series: [HOLMES], total: 1 });
    vi.mocked(api.tvSeriesSummary).mockImplementation(async (id) => {
      if (id !== HOLMES.id) throw new ApiError(404, { error: 'not_found' });
      return { ...HOLMES, overview: null, path: null, seasons: [], newestSeason: null };
    });
  });

  it('opens over the list it was picked from', async () => {
    const user = openAt('/tv?q=holmes');
    const link = await screen.findByRole('link', { name: /Sherlock Holmes/ });
    await user.click(link);
    await popUp('Sherlock Holmes');
    expect(address()).toBe('/tv/series/holmes');
    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe('/tv?q=holmes');
    expect(link).toHaveFocus();
  });

  it('opens from its address, over the TV library', async () => {
    const user = openAt('/tv/series/holmes');
    await popUp('Sherlock Holmes');
    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe('/tv');
  });

  it('shows the "not found" page when there is no such series', async () => {
    openAt('/tv/series/nothing');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
  });
});

describe('an address that says where to start', () => {
  const start = { posterUrl: null, backdropUrl: null, backdropUrlLarge: null, qualityProfileId: null, qualityProfileName: null };
  const series: TvSeriesListItemDto = {
    ...start, id: 'pilot', title: 'Pilot 01', tmdbId: null, monitored: true, status: null, network: null,
    firstAiredAt: null, stats: { total: 2, aired: 2, withFile: 2, missing: 0 }, bestQuality: null,
  };
  const signIn = (role: 'admin' | 'user') =>
    vi.mocked(api.me).mockResolvedValue({
      user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
    });
  const matchField = () => screen.findByRole('searchbox', { name: 'Search TMDB' });

  beforeEach(() => {
    vi.mocked(api.tvSeries).mockResolvedValue({ series: [series], total: 1 });
    vi.mocked(api.tvSeriesSummary).mockResolvedValue({
      ...series, overview: null, path: null, newestSeason: 2,
      seasons: [{ seasonNumber: 1, episodes: 1, missing: 0 }, { seasonNumber: 2, episodes: 1, missing: 0 }],
    });
    vi.mocked(api.tvSeriesSeason).mockImplementation(async (_id, seasonNumber) => ({ seasonNumber, episodes: [] }));
    vi.mocked(api.qualityProfiles).mockResolvedValue([]);
    vi.mocked(api.movieQualityProfiles).mockResolvedValue([]);
    vi.mocked(api.tvSeriesGrabs).mockResolvedValue({ grabs: [] });
    vi.mocked(api.movieGrabs).mockResolvedValue({ grabs: [] });
  });

  // Before the admin's: the app keeps who is signed in until it asks again.
  it('shows everyone else the episodes', async () => {
    signIn('user');
    openAt('/tv/series/pilot?identify');
    await popUp('Pilot 01');
    expect(screen.getByRole('tab', { name: 'Episodes' })).toHaveAttribute('aria-selected', 'true');
  });

  it('takes an admin from an unmatched series to its TMDB search in one click', async () => {
    signIn('admin');
    const user = openAt('/tv');
    const link = await screen.findByRole('link', { name: /Pilot 01.*Needs identify/ });
    await waitFor(() => expect(link).toHaveAttribute('href', '/tv/series/pilot?identify'));
    await user.click(link);
    await popUp('Pilot 01');
    expect(await matchField()).toHaveValue('Pilot 01');
    await waitFor(() => expect(screen.getByRole('searchbox', { name: 'Search TMDB' })).toHaveFocus());

    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe('/tv');
  });

  it('takes an admin from an unmatched movie to its TMDB search in one click', async () => {
    signIn('admin');
    vi.mocked(api.movieLibrary).mockResolvedValue({ movies: [{ ...item('haxan', 'Haxan'), tmdbId: null }], total: 1 });
    vi.mocked(api.movieLibraryDetail).mockResolvedValue({
      ...item('haxan', 'Haxan'), tmdbId: null, sortTitle: null, overview: null, path: null, mediaItemId: null,
      createdAt: '2026-01-01T00:00:00.000Z', collectionId: null, collectionName: null, collectionMonitored: null,
    } as MovieLibraryDetailDto);
    const user = openAt('/movies');
    const link = await movieLink(/Haxan/);
    await waitFor(() => expect(link).toHaveAttribute('href', '/movies/haxan?identify'));
    await user.click(link);
    await popUp('Haxan');
    await waitFor(() => expect(screen.getByRole('searchbox', { name: 'Search TMDB' })).toHaveFocus());
  });

  it('does nothing for a title that has its match', async () => {
    signIn('admin');
    openAt('/movies/dune?identify');
    await popUp('Dune');
    expect(await screen.findByRole('button', { name: 'Replace match' })).toHaveAttribute('aria-expanded', 'false');
  });

  it.each([
    ['1', 1],
    ['9', 2],
    ['x', 2],
  ])('opens a series at season %s, or at its newest', async (asked, shown) => {
    signIn('user');
    openAt(`/tv/series/pilot?season=${asked}`);
    expect(await screen.findByRole('combobox', { name: 'Season' })).toHaveValue(String(shown));
  });
});

describe('albums and books', () => {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const album = {
    id: 'planets', artistId: 'holst', title: 'The Planets', releaseMbid: null, releaseGroupId: null,
    year: null, monitored: true, mediaItemId: null, artworkUrl: null, quality: null, createdAt,
    trackCount: 7, tracksWithFile: 7, missing: false,
  };
  const artist = {
    id: 'holst', artistMbid: null, name: 'Gustav Holst', sortName: null, monitored: true,
    path: null, qualityProfileId: null, artworkUrl: null, createdAt,
    albumCount: 1, missingCount: 0,
  };
  const book = {
    id: 'machine', authorId: 'wells', title: 'The Time Machine', workKey: null, year: null,
    monitored: true, createdAt, coverUrl: null, hasFile: true, formats: ['epub' as const], missing: false,
  };
  const author = {
    id: 'wells', authorKey: null, name: 'H. G. Wells', sortName: null, monitored: true,
    path: null, qualityProfileId: null, createdAt, bookCount: 1, missingCount: 0,
  };
  const unknown = new ApiError(404, { error: 'not_found' });

  beforeEach(() => {
    vi.mocked(api.musicLibrary).mockResolvedValue({ artists: [artist], total: 1 });
    vi.mocked(api.musicArtistDetail).mockResolvedValue({ artist, albums: [album] });
    vi.mocked(api.musicAlbumDetail).mockImplementation(async (id) => {
      if (id !== album.id) throw unknown;
      return { album, artistName: artist.name, qualityProfileName: null, tracks: [] };
    });
    vi.mocked(api.booksLibrary).mockResolvedValue({ authors: [author], total: 1 });
    vi.mocked(api.bookAuthorDetail).mockResolvedValue({ author, books: [book] });
    vi.mocked(api.bookDetail).mockImplementation(async (id) => {
      if (id !== book.id) throw unknown;
      return { book, authorName: author.name, qualityProfileName: null, coverUrl: null, editions: [] };
    });
  });

  it.each([
    ['The Planets', '/music/artists/holst', '/music/albums/planets', '/music', 'Gustav Holst'],
    ['The Time Machine', '/books/authors/wells', '/books/books/machine', '/books', 'H. G. Wells'],
  ])('%s opens over the page it was picked from, or over its library', async (title, page, own, library, creator) => {
    const user = openAt(page);
    const link = await screen.findByRole('link', { name: new RegExp(title) });
    await user.click(link);
    await popUp(title);
    expect(address()).toBe(own);
    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe(page);
    expect(link).toHaveFocus();

    cleanup();
    openAt(own);
    await popUp(title);
    await user.click(screen.getByRole('link', { name: `Go to ${creator}` }));
    await noPopUp();
    expect(address()).toBe(page);
    expect(await screen.findByRole('heading', { name: creator })).toBeVisible();
    // Back to the title, which then closes to its library.
    await back();
    await popUp(title);
    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe(library);
  });

  it('keep the way back to a searched list when they lead to the page below them', async () => {
    const user = openAt('/music?q=hol');
    await user.click(await screen.findByRole('link', { name: /Gustav Holst/ }));
    await user.click(await screen.findByRole('link', { name: /The Planets/ }));
    await popUp('The Planets');
    await user.click(screen.getByRole('link', { name: 'Go to Gustav Holst' }));
    await noPopUp();
    expect(screen.getByRole('link', { name: 'Back to Music' })).toHaveAttribute('href', '/music?q=hol');
  });

  it.each(['/music/albums/nothing', '/books/books/nothing'])(
    'show the "not found" page at %s',
    async (url) => {
      openAt(url);
      expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
    },
  );
});

describe('a title opened from another title', () => {
  it('goes back to that one with Back, and closes both at once', async () => {
    const user = openAt('/movies');
    const link = await movieLink(/Dune/);
    await user.click(link);
    await popUp('Dune');
    await user.click(await screen.findByRole('link', { name: 'On to Heat' }));
    expect((await popUp('Heat')).contains(document.activeElement)).toBe(true);
    await waitFor(() => expect(document.title).toBe('Heat · Mediarr'));

    await back();
    expect((await popUp('Dune')).contains(document.activeElement)).toBe(true);
    await user.click(await screen.findByRole('link', { name: 'On to Heat' }));
    await popUp('Heat');

    await user.keyboard('{Escape}');
    await noPopUp();
    expect(address()).toBe('/movies');
    await waitFor(() => expect(document.title).toBe('Movies · Mediarr'));
    expect(link).toHaveFocus();
  });
});

describe('removing a title from the library (#521)', () => {
  let library: MovieLibraryItemDto[];
  beforeEach(() => {
    library = [...MOVIES];
    vi.mocked(api.me).mockResolvedValue({
      user: { id: 'u1', username: 'sam', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' },
    });
    vi.mocked(api.wantedGets).mockResolvedValue({ items: [] });
    vi.mocked(api.movieGrabs).mockResolvedValue({ grabs: [] });
    vi.mocked(api.movieQualityProfiles).mockResolvedValue([]);
    vi.mocked(api.movieLibrary).mockImplementation(async () => ({
      movies: library,
      total: library.length,
    }));
    vi.mocked(api.removeMovie).mockReset().mockImplementation(async (id) => {
      library = library.filter((movie) => movie.id !== id);
    });
  });

  async function askToRemove() {
    const user = openAt('/movies');
    await user.click(await movieLink(/Heat/));
    await user.click(await screen.findByRole('button', { name: 'Remove from library' }));
    return user;
  }
  const question = () => screen.getByRole('alertdialog', { name: 'Remove Heat from your library?' });

  it('asks first, then goes back to the list without it', async () => {
    const user = await askToRemove();
    expect(question()).toHaveAccessibleDescription(/No files are deleted/);
    expect(api.removeMovie).not.toHaveBeenCalled();
    const lookups = vi.mocked(api.movieLibraryDetail).mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await noPopUp();
    expect(api.removeMovie).toHaveBeenCalledWith('heat');
    expect(address()).toBe('/movies');
    await waitFor(() => expect(screen.queryByRole('link', { name: /Heat/ })).toBeNull());
    expect(await movieLink(/Dune/)).toBeInTheDocument();
    // Asking for the removed title would show "not found" for a moment.
    expect(api.movieLibraryDetail).toHaveBeenCalledTimes(lookups);
  });

  it('does not go back again for somebody who left before it was done', async () => {
    let finish = () => {};
    vi.mocked(api.removeMovie).mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const user = await askToRemove();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await back();
    await noPopUp();
    expect(address()).toBe('/movies');
    const lists = vi.mocked(api.movieLibrary).mock.calls.length;

    await act(async () => finish());
    // The list is loaded again all the same.
    await waitFor(() => expect(vi.mocked(api.movieLibrary).mock.calls.length).toBeGreaterThan(lists));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(address()).toBe('/movies');
  });

  it('does not go back again when it is done just as somebody leaves', async () => {
    let finish = () => {};
    vi.mocked(api.removeMovie).mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const user = await askToRemove();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    // The address has changed by then, and the pop-up is still on the page.
    window.addEventListener('popstate', () => finish(), { once: true });
    await back();
    await waitFor(() => expect(address()).toBe('/movies'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await noPopUp();
    expect(address()).toBe('/movies');
  });

  it('does nothing on Cancel', async () => {
    const user = await askToRemove();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await popUp('Heat')).toBeInTheDocument();
    expect(api.removeMovie).not.toHaveBeenCalled();
  });

  it.each([
    ['has_file', /still has files/],
    ['download_running', /still running/],
  ])('says why it refuses: %s', async (error, text) => {
    vi.mocked(api.removeMovie).mockRejectedValue(new ApiError(409, { error }));
    const user = await askToRemove();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(question()).toBeInTheDocument();
  });
});
