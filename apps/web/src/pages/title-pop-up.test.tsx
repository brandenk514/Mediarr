import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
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
      movieLibrary: vi.fn(),
      movieLibraryDetail: vi.fn(),
      movieGrabs: vi.fn(),
      movieQualityProfiles: vi.fn(),
    },
  };
});

// No title links to another one yet. Until an album or a book does, the
// release search of "Dune" holds such a link here.
vi.mock('./ReleaseSearchPanel', () => ({
  ReleaseSearchPanel: ({ initialQuery }: { initialQuery: string }) =>
    initialQuery === 'Dune' ? <TitleLink to="/movies/heat">On to Heat</TitleLink> : null,
}));

function item(id: string, title: string): MovieLibraryItemDto {
  return {
    id, title, tmdbId: 1, year: 2000, posterUrl: null, backdropUrl: null, backdropUrlLarge: null,
    monitored: true, qualityProfileId: null, qualityProfileName: null, filePath: null, quality: null,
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
      createdAt: '2026-01-01T00:00:00.000Z', collectionName: null,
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
        { kind: 'movie', id: 'dune', title: 'Dune', year: 2000, creator: null, artworkUrl: null, posterUrl: null },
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
    stats: { total: 0, aired: 0, withFile: 0 }, bestQuality: null,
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
