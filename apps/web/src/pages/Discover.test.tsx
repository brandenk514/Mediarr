import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type {
  DiscoverBrowseDto,
  DiscoverPersonDetailDto,
  DiscoverPreferencesDto,
  DiscoverSearchDto,
  DiscoverSettings,
  DiscoverTitleDetailDto,
  DiscoverTitleDto,
  MovieLibraryDetailDto,
  UserDto,
} from '@mediarr/shared';
import App from '../App';
import { api, ApiError } from '../lib/api';

/** Discover, and its titles on the other pages (#342). */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      moduleVisibility: vi.fn(),
      home: vi.fn(),
      search: vi.fn(),
      movieLibrary: vi.fn(),
      movieLibraryDetail: vi.fn(),
      movieGrabs: vi.fn(),
      movieQualityProfiles: vi.fn(),
      movieMetadataSearch: vi.fn(),
      identifyMovieTmdbId: vi.fn(),
      wantedGets: vi.fn(),
      getWanted: vi.fn(),
      discoverPreferences: vi.fn(),
      discoverTrending: vi.fn(),
      discoverUpcoming: vi.fn(),
      discoverBrowse: vi.fn(),
      discoverServices: vi.fn(),
      discoverRatings: vi.fn(),
      discoverKeywords: vi.fn(),
      discoverStudios: vi.fn(),
      discoverKeyword: vi.fn(),
      discoverStudio: vi.fn(),
      discoverNetwork: vi.fn(),
      discoverSearch: vi.fn(),
      discoverGenres: vi.fn(),
      discoverTitle: vi.fn(),
      discoverCredits: vi.fn(),
      discoverSeason: vi.fn(),
      discoverPerson: vi.fn(),
      discoverCollection: vi.fn(),
    },
  };
});

let lastId = 0;

function title(name: string, more: Partial<DiscoverTitleDto> = {}): DiscoverTitleDto {
  lastId += 1;
  return {
    type: 'movie', tmdbId: lastId, title: name, overview: null, posterUrl: null, backdropUrl: null,
    backdropUrlLarge: null, releaseDate: '1927-03-06', score: 8.1, status: 'not_in_library',
    libraryId: null, ...more,
  };
}

function detail(name: string, more: Partial<DiscoverTitleDetailDto> = {}): DiscoverTitleDetailDto {
  return {
    ...title(name), genres: [], runtimeMinutes: null, seasonCount: null, makers: [], cast: [],
    trailerUrl: null, collection: null, seasons: [], studios: [], networks: [], keywords: [], recommendations: [], similar: [], ...more,
  };
}

function page(...titles: DiscoverTitleDto[]): DiscoverBrowseDto {
  return { page: 1, totalPages: 1, totalTitles: titles.length, titles };
}

function preferences(defaults: Partial<DiscoverSettings> = {}): DiscoverPreferencesDto {
  return {
    own: { releaseRegion: null, streamingRegion: null, languages: null },
    defaults: {
      releaseRegion: 'US', streamingRegion: 'US', languages: [], hideInLibrary: false,
      hideRequested: false, ...defaults,
    },
  };
}

function searchResult(titles: DiscoverTitleDto[] = [], people: DiscoverSearchDto['people'] = []): DiscoverSearchDto {
  return { ...page(...titles), people };
}

const METROPOLIS = title('Metropolis', { status: 'available', libraryId: 'metropolis' });
const SUNRISE = title('Sunrise', { score: null });
const DECOY = title('Decoy', { type: 'series', releaseDate: '1957-10-14', score: 7 });
const FAIRBANKS: DiscoverPersonDetailDto = {
  tmdbId: 77, name: 'Douglas Fairbanks', photoUrl: null, knownFor: 'Acting', biography: null,
  birthday: null, deathday: null, acting: [], crew: [],
};
const LIBRARY_MOVIE = {
  id: 'metropolis', title: 'Metropolis', tmdbId: 19, year: 1927, posterUrl: null, backdropUrl: null,
  backdropUrlLarge: null, monitored: true, qualityProfileId: null, qualityProfileName: null,
  filePath: '/movies/metropolis.mkv', released: true, quality: null, sortTitle: null, overview: null,
  path: null, mediaItemId: null, createdAt: '2026-01-01T00:00:00.000Z', collectionId: null,
  collectionName: null, collectionMonitored: null,
} as MovieLibraryDetailDto;
const UNCONFIGURED = new ApiError(503, { error: 'provider_not_configured' });
const FAILED = new ApiError(502, { error: 'provider_unavailable' });
/** A failed request is tried once more, after a second. */
const RETRIED = { timeout: 3000 };

function signIn(role: UserDto['role']) {
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role, createdAt: '2026-01-01T00:00:00.000Z' },
  });
}

/** The app keeps one cache for its whole life: here, for one test. */
const mountCache = vi.spyOn(QueryClient.prototype, 'mount');
afterEach(() => (mountCache.mock.contexts as QueryClient[]).forEach((client) => client.clear()));

function openAt(address: string) {
  window.history.pushState(null, '', address);
  render(<App />);
  return userEvent.setup();
}

const address = () => window.location.pathname + window.location.search;
const row = (name: string) => screen.findByRole('region', { name });
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const mainNav = () => screen.findByRole('navigation', { name: 'Main' });

beforeEach(() => {
  Object.values(api).forEach((call) => vi.mocked(call).mockReset());
  signIn('user');
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.discoverPreferences).mockResolvedValue(preferences());
  vi.mocked(api.discoverTrending).mockResolvedValue(page(METROPOLIS, SUNRISE, DECOY));
  vi.mocked(api.discoverUpcoming).mockResolvedValue(
    page(title('Northlight', { type: 'series', releaseDate: '2999-01-08', score: null })),
  );
  vi.mocked(api.discoverBrowse).mockImplementation(async (type) =>
    page(type === 'movie' ? title('The Gold Rush') : title('Dragnet', { type })),
  );
  vi.mocked(api.discoverSearch).mockResolvedValue(searchResult());
  vi.mocked(api.discoverGenres).mockResolvedValue({
    movie: [{ id: 12, name: 'Adventure' }, { id: 18, name: 'Drama' }],
    series: [{ id: 18, name: 'Drama' }],
  });
  vi.mocked(api.discoverServices).mockResolvedValue({ region: 'US', services: [] });
  vi.mocked(api.movieLibrary).mockResolvedValue({ movies: [], total: 0 });
  vi.mocked(api.movieGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.movieQualityProfiles).mockResolvedValue([]);
  vi.mocked(api.wantedGets).mockResolvedValue({ items: [] });
  vi.mocked(api.home).mockResolvedValue({ featured: null, rows: [], continue: { failed: false, items: [] }, needsMediaServer: false });
  vi.mocked(api.search).mockResolvedValue({ results: [], truncated: false });
});

describe('the Discover page', () => {
  it('shows the rows, what the library has, and where the titles come from', async () => {
    openAt('/discover');
    expect(await heading('Discover')).toBeVisible();
    const trending = within(await row('Trending this week'));
    expect(trending.getByRole('link', { name: /^Metropolis/ })).toHaveAttribute('href', '/movies/metropolis');
    expect(trending.getByText('In your library')).toBeVisible();
    expect(trending.getByText('1927 movie, scored 8.1')).toBeVisible();
    // No score, not "scored 0".
    expect(trending.getByText('1927 movie')).toBeVisible();
    expect(trending.getByRole('link', { name: /^Decoy/ })).toHaveAttribute('href', `/discover/series/${DECOY.tmdbId}`);
    expect(within(await row('Coming soon')).getByText('New series, starts January 8, 2999')).toBeVisible();
    expect(await row('Popular movies')).toBeVisible();
    expect(await row('Popular series')).toBeVisible();
    expect(screen.getByText(/not endorsed or certified by TMDB/)).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Adventure' })).toHaveAttribute(
      'href', '/discover/browse?type=movie&genre=12',
    );
    expect(screen.getByRole('link', { name: 'See all: Trending this week' })).toHaveAttribute(
      'href', '/discover/browse?type=movie&list=trending',
    );
  });

  it('features a trending title that the library lacks, once', async () => {
    const wide = { backdropUrlLarge: '/wide.jpg' };
    vi.mocked(api.discoverTrending).mockResolvedValue(
      page({ ...METROPOLIS, ...wide }, { ...DECOY, ...wide }, SUNRISE),
    );
    openAt('/discover');
    expect(await screen.findByRole('heading', { level: 2, name: 'Decoy' })).toBeVisible();
    expect(screen.getByText('Trending this week. 1957 series, scored 7.0')).toBeVisible();
    expect(within(await row('Trending this week')).queryByText('Decoy')).toBeNull();
  });

  it('keeps to one type when asked', async () => {
    const user = openAt('/discover');
    await row('Popular movies');
    await user.click(screen.getByRole('button', { name: 'TV' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Popular movies' })).toBeNull());
    expect(await row('Popular series')).toBeVisible();
    expect(api.discoverTrending).toHaveBeenLastCalledWith('series', 1);
    expect(await screen.findByRole('link', { name: 'Drama' })).toHaveAttribute(
      'href', '/discover/browse?type=series&genre=18',
    );
  });

  it('says that it is loading', async () => {
    vi.mocked(api.discoverTrending).mockReturnValue(new Promise(() => {}));
    openAt('/discover');
    expect(await screen.findByText('Loading titles…')).toBeVisible();
  });

  it('says so when there is nothing', async () => {
    vi.mocked(api.discoverTrending).mockResolvedValue(page());
    vi.mocked(api.discoverUpcoming).mockResolvedValue(page());
    vi.mocked(api.discoverBrowse).mockResolvedValue(page());
    openAt('/discover');
    expect(await screen.findByText('There is nothing to show here right now.')).toBeVisible();
  });

  it('keeps the other rows when one fails, and loads that one again', async () => {
    vi.mocked(api.discoverUpcoming).mockRejectedValue(FAILED);
    const user = openAt('/discover');
    expect(await screen.findByText('Could not load the titles that are coming soon.', {}, RETRIED)).toBeVisible();
    expect(await row('Popular movies')).toBeVisible();
    vi.mocked(api.discoverUpcoming).mockResolvedValue(page(title('Paper Planets')));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(within(await row('Coming soon')).getByText('Paper Planets')).toBeVisible();
  });

  it('reports a failure of everything once, and loads it all again', async () => {
    for (const load of [api.discoverTrending, api.discoverUpcoming, api.discoverBrowse, api.discoverGenres]) {
      vi.mocked(load).mockRejectedValue(FAILED);
    }
    const user = openAt('/discover');
    expect(await screen.findByText('Could not load these titles.', {}, RETRIED)).toBeVisible();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    vi.mocked(api.discoverTrending).mockResolvedValue(page(SUNRISE));
    vi.mocked(api.discoverUpcoming).mockResolvedValue(page(title('Paper Planets')));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(within(await row('Trending this week')).getByText('Sunrise')).toBeVisible();
    expect(await row('Coming soon')).toBeVisible();
  });

  it.each([
    ['admin', /Set TMDB_API_KEY on the server/],
    ['user', /Whoever runs the server can add a TMDB key/],
  ] as const)('tells an %s once what is missing without a TMDB key', async (role, text) => {
    signIn(role);
    for (const load of [api.discoverTrending, api.discoverUpcoming, api.discoverBrowse, api.discoverGenres]) {
      vi.mocked(load).mockRejectedValue(UNCONFIGURED);
    }
    openAt('/discover');
    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    // Trying again can't help.
    expect(api.discoverTrending).toHaveBeenCalledTimes(1);
  });

  it('does not take a proxy that cannot reach the server for a missing key', async () => {
    signIn('admin');
    for (const load of [api.discoverTrending, api.discoverUpcoming, api.discoverBrowse, api.discoverGenres]) {
      vi.mocked(load).mockRejectedValue(new ApiError(503, null));
    }
    openAt('/discover');
    expect(await screen.findByText('Could not load these titles.', {}, RETRIED)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByText(/TMDB_API_KEY/)).toBeNull();
  });
});

describe('a hidden module', () => {
  it.each([[['discover' as const]], [['tv' as const, 'movies' as const]]])(
    'takes Discover off every page: %s',
    async (hidden) => {
      vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden });
      openAt('/discover');
      expect(await screen.findByText('Page not found')).toBeVisible();
      expect(within(await mainNav()).queryByRole('link', { name: 'Discover' })).toBeNull();
      expect(api.discoverTrending).not.toHaveBeenCalled();
    },
  );

  it('fills its rows from the next pages, in the order of the dates', async () => {
    const coming = (name: string, releaseDate: string) => title(name, { releaseDate });
    vi.mocked(api.discoverUpcoming).mockImplementation(async (_type, number = 1) => ({
      page: number, totalPages: 2,
      titles: number === 1 ? [coming('Third', '2999-03-01')] : [coming('First', '2999-01-01'), coming('Second', '2999-02-01')],
    }));
    openAt('/discover');
    const links = within(await row('Coming soon')).getAllByRole('link', { name: /^(First|Second|Third)/ });
    expect(links.map((link) => link.textContent?.match(/First|Second|Third/)?.[0])).toEqual(['First', 'Second', 'Third']);
  });

  it('asks for no more than two pages for each of its rows', async () => {
    const empty = async (number = 1) => ({ page: number, totalPages: 500, totalTitles: null, titles: [] });
    vi.mocked(api.discoverTrending).mockImplementation((_type, number) => empty(number));
    vi.mocked(api.discoverUpcoming).mockImplementation((_type, number) => empty(number));
    vi.mocked(api.discoverBrowse).mockImplementation(async (type, _genre, number) =>
      type === 'movie' ? page(METROPOLIS) : empty(number),
    );
    openAt('/discover');
    expect(await row('Popular movies')).toBeVisible();
    await waitFor(() => {
      expect(vi.mocked(api.discoverTrending).mock.calls.map(([, number]) => number)).toEqual([1, 2]);
      expect(vi.mocked(api.discoverUpcoming).mock.calls.map(([, number]) => number)).toEqual([1, 2]);
      expect(
        vi.mocked(api.discoverBrowse).mock.calls.filter(([type]) => type === 'series').map(([, , number]) => number),
      ).toEqual([1, 2]);
    });
  });

  it('leaves only the other type', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['tv'] });
    openAt('/discover');
    expect(await row('Popular movies')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'TV' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Popular series' })).toBeNull();
    expect(vi.mocked(api.discoverBrowse).mock.calls.map(([type]) => type)).not.toContain('series');
  });
});

describe('the page with all titles of a kind', () => {
  /** As many as a page needs to be shown without the next one. */
  const TEN = Array.from({ length: 10 }, (_, index) => title(`Reel ${index}`));

  it('hides what is in the library when asked to, and keeps that in the address', async () => {
    vi.mocked(api.discoverBrowse).mockImplementation(async (_type, _genre, _page, hide) =>
      page(...(hide ? [SUNRISE] : [METROPOLIS, SUNRISE])),
    );
    const user = openAt('/discover/browse?type=movie&genre=18');
    expect(await screen.findByRole('link', { name: /^Metropolis/ })).toBeVisible();
    const hide = () => screen.getByRole('switch', { name: 'Hide what’s in the library' });
    expect(hide()).not.toBeChecked();
    await user.click(hide());
    await waitFor(() => expect(screen.queryByRole('link', { name: /^Metropolis/ })).toBeNull());
    expect(await screen.findByRole('link', { name: /^Sunrise/ })).toBeVisible();
    expect(hide()).toBeChecked();
    expect(address()).toBe('/discover/browse?type=movie&genre=18&hide=true');

    await user.click(screen.getByRole('button', { name: 'Series' }));
    expect(await heading('Drama series')).toBeVisible();
    expect(address()).toBe('/discover/browse?type=series&genre=18&hide=true');
    await user.click(hide());
    expect(address()).toBe('/discover/browse?type=series&genre=18&hide=false');
  });

  it('starts the switch from the setting of the server', async () => {
    vi.mocked(api.discoverPreferences).mockResolvedValue(preferences({ hideInLibrary: true }));
    openAt('/discover/browse?type=movie');
    const hide = await screen.findByRole('switch', { name: 'Hide what’s in the library' });
    await waitFor(() => expect(hide).toBeChecked());
    // The server knows its own setting.
    expect(api.discoverBrowse).toHaveBeenLastCalledWith('movie', {}, 1, undefined);
  });

  it('goes on to the next page by itself when everything on one is hidden', async () => {
    vi.mocked(api.discoverBrowse).mockImplementation(async (_type, _genre, number = 1) => ({
      page: number, totalPages: 9, totalTitles: 99, titles: number === 3 ? TEN : number === 4 ? [SUNRISE] : [],
    }));
    const user = openAt('/discover/browse?type=movie');
    expect(await screen.findByRole('link', { name: /^Reel 9/ })).toBeVisible();
    expect(vi.mocked(api.discoverBrowse).mock.calls.map(([, , number]) => number)).toEqual([1, 2, 3]);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: /^Sunrise/ })).toBeVisible();
    // No page is asked for twice, and none is left out.
    expect(vi.mocked(api.discoverBrowse).mock.calls.map(([, , number]) => number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('says that everything is hidden so far, and still offers more', async () => {
    vi.mocked(api.discoverBrowse).mockImplementation(async (_type, _genre, number = 1) => ({
      page: number, totalPages: 7, totalTitles: 99, titles: number === 7 ? [SUNRISE] : [],
    }));
    const user = openAt('/discover/browse?type=movie');
    expect(await screen.findByText(/^Everything up to here is hidden/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: /^Sunrise/ })).toBeVisible();
    expect(screen.queryByText(/^Everything up to here is hidden/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('keeps what it has when a page after it fails', async () => {
    vi.mocked(api.discoverBrowse).mockImplementation(async (_type, _genre, number = 1) => {
      if (number === 2) throw FAILED;
      return { page: number, totalPages: 5, totalTitles: 99, titles: [SUNRISE] };
    });
    openAt('/discover/browse?type=movie');
    expect(await screen.findByRole('link', { name: /^Sunrise/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show more' })).toBeVisible();
  });

  it('names the genre, and keeps it for the other type only when that has it', async () => {
    const user = openAt('/discover/browse?type=movie&genre=18');
    expect(await heading('Drama movies')).toBeVisible();
    expect(api.discoverBrowse).toHaveBeenLastCalledWith('movie', { genre: '18' }, 1, undefined);
    await user.click(screen.getByRole('button', { name: 'Series' }));
    expect(await heading('Drama series')).toBeVisible();
    expect(address()).toBe('/discover/browse?type=series&genre=18');

    await user.click(screen.getByRole('button', { name: 'Movies' }));
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Genre' }), 'Adventure');
    expect(await heading('Adventure movies')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Series' }));
    expect(await heading('Popular series')).toBeVisible();
    expect(address()).toBe('/discover/browse?type=series');
  });

  it('adds the next page, without a title that moved onto it', async () => {
    const second = title('The Black Pirate');
    vi.mocked(api.discoverTrending).mockImplementation(async (_type, number = 1) => ({
      page: number, totalPages: 2, totalTitles: 99, titles: number === 1 ? [...TEN, SUNRISE] : [SUNRISE, second],
    }));
    const user = openAt('/discover/browse?type=movie&list=trending');
    expect(await heading('Trending movies')).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: /^The Black Pirate/ })).toBeVisible();
    expect(screen.getAllByRole('link', { name: /^Sunrise/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('offers to try again when it fails', async () => {
    vi.mocked(api.discoverBrowse).mockRejectedValue(FAILED);
    openAt('/discover/browse?type=movie');
    expect(await screen.findByText('Could not load these titles.', {}, RETRIED)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});

describe('the filters of that page (#523)', () => {
  /** The filters of the last request. */
  const asked = () => vi.mocked(api.discoverBrowse).mock.lastCall?.[1];
  const select = (name: string) => screen.findByRole('combobox', { name });
  const inUse = () =>
    within(screen.getByRole('group', { name: 'Filters in use' }))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label')?.replace('Remove filter: ', '') ?? button.textContent);
  const openMore = async (user: ReturnType<typeof openAt>) => {
    await user.click(await screen.findByRole('button', { name: 'More filters' }));
    return within(screen.getByRole('region', { name: 'More filters' }));
  };

  beforeEach(() => {
    vi.mocked(api.discoverServices).mockResolvedValue({ region: 'GB', services: [{ id: 8, name: 'Netflix' }] });
    vi.mocked(api.discoverRatings).mockResolvedValue({ region: 'US', ratings: ['PG', 'R'] });
    vi.mocked(api.discoverKeywords).mockResolvedValue({ items: [{ id: 818, name: 'based on novel' }, { id: 10, name: 'heist' }] });
    vi.mocked(api.discoverKeyword).mockImplementation(async (id) => ({ id, name: id === 10 ? 'heist' : 'pirates' }));
    vi.mocked(api.discoverStudio).mockResolvedValue({ id: 3, name: 'Pixar' });
    vi.mocked(api.discoverNetwork).mockResolvedValue({ id: 49, name: 'HBO' });
  });

  it('combines them, keeps them in the address, and takes each off with its button', async () => {
    const user = openAt('/discover/browse?type=movie');
    expect(await screen.findByText('1 movie')).toBeVisible();
    await user.selectOptions(await select('Genre'), 'Drama');
    expect(await heading('Drama movies')).toBeVisible();
    await user.selectOptions(await select('Year'), '1990 to 1999');
    await user.selectOptions(await select('Language'), 'Korean');
    await user.selectOptions(await select('Length'), '1 to 2 hours');
    await user.selectOptions(await select('Score'), '7 or higher');
    await user.selectOptions(await select('Streaming'), 'Netflix');
    await user.selectOptions(await select('Sort by'), 'Newest first');
    const all = {
      genre: '18', from: '1990-01-01', to: '1999-12-31', language: 'ko', minRuntime: '60', maxRuntime: '120',
      minScore: '7', service: '8', sort: 'date.desc',
    };
    await waitFor(() => expect(asked()).toEqual(all));
    expect(address()).toBe(`/discover/browse?${new URLSearchParams({ type: 'movie', ...all })}`);
    expect(await heading('Movies')).toBeVisible();
    expect(inUse()).toEqual(['Drama', '1990 to 1999', 'Korean', '1 to 2 hours', 'Score 7 or higher', 'Netflix', 'Clear filters']);

    await user.click(screen.getByRole('button', { name: 'Remove filter: 1990 to 1999' }));
    await waitFor(() => expect(asked()).not.toHaveProperty('from'));
    expect(asked()).not.toHaveProperty('to');
    expect(await select('Year')).toHaveDisplayValue('Any year');
    // The focus goes on to another filter, not to the top of the page.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove filter: Drama' })).toHaveFocus());

    // The order is no filter.
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(asked()).toEqual({ sort: 'date.desc' }));
    expect(screen.queryByRole('group', { name: 'Filters in use' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'More filters' })).toHaveFocus());
  });

  it('keeps both of two changes that come before the page is drawn again', async () => {
    openAt('/discover/browse?type=movie');
    const [score, year] = [await select('Score'), await select('Year')];
    const valueOf = (box: HTMLElement, name: string) =>
      within(box).getByRole<HTMLOptionElement>('option', { name }).value;
    act(() => {
      fireEvent.change(score, { target: { value: valueOf(score, '7 or higher') } });
      fireEvent.change(year, { target: { value: valueOf(year, 'Before 1950') } });
    });
    await waitFor(() => expect(asked()).toEqual({ minScore: '7', to: '1949-12-31' }));
  });

  it('comes back to the filters before with the back button', async () => {
    const user = openAt('/discover/browse?type=movie&genre=18');
    await user.selectOptions(await select('Score'), '8 or higher');
    await waitFor(() => expect(asked()).toEqual({ genre: '18', minScore: '8' }));
    act(() => window.history.back());
    await waitFor(() => expect(asked()).toEqual({ genre: '18' }));
    expect(await select('Score')).toHaveDisplayValue('Any score');
  });

  it('leaves out what makes no sense in an address', async () => {
    openAt(
      '/discover/browse?type=movie&genre=x&from=2021-01-01&to=2020-01-01&minScore=99&status=ended&network=49&sort=best&language=ko',
    );
    expect(await screen.findByText('1 movie')).toBeVisible();
    expect(asked()).toEqual({ language: 'ko' });
  });

  it('takes the trending titles for the popular ones once there is a filter', async () => {
    const user = openAt('/discover/browse?type=movie&list=trending');
    expect(await heading('Trending movies')).toBeVisible();
    expect(await screen.findByRole('link', { name: /^Sunrise/ })).toBeVisible();
    expect(screen.queryByText('3 movies')).toBeNull();
    await user.selectOptions(await select('Sort by'), 'Title, A to Z');
    await waitFor(() => expect(asked()).toEqual({ sort: 'title.asc' }));
    expect(address()).toBe('/discover/browse?type=movie&sort=title.asc');
  });

  it('checks a range before it asks for it', async () => {
    const user = openAt('/discover/browse?type=movie');
    const more = await openMore(user);
    const [shortest, longest] = ['Shortest, in minutes', 'Longest, in minutes'].map((name) => more.getByRole('textbox', { name }));
    await user.type(shortest!, '90{Enter}');
    await waitFor(() => expect(asked()).toEqual({ minRuntime: '90' }));
    expect(inUse()).toContain('At least 90 min');
    expect(await select('Length')).toHaveDisplayValue('Other');

    const calls = vi.mocked(api.discoverBrowse).mock.calls.length;
    await user.type(longest!, '60');
    await user.tab();
    expect(await more.findByText('The start of this range is after its end.')).toBeVisible();
    await user.clear(longest!);
    await user.type(longest!, 'long{Enter}');
    expect(await more.findByText('Enter whole minutes, up to 1,000.')).toBeVisible();
    expect(api.discoverBrowse).toHaveBeenCalledTimes(calls);

    await user.clear(longest!);
    await user.type(longest!, '100{Enter}');
    await waitFor(() => expect(asked()).toEqual({ minRuntime: '90', maxRuntime: '100' }));
    expect(more.queryByRole('alert')).toBeNull();
    // Off with its button, the fields are empty again.
    await user.click(screen.getByRole('button', { name: 'Remove filter: 90 to 100 min' }));
    await waitFor(() => expect(shortest).toHaveValue(''));
    expect(longest).toHaveValue('');
  });

  it('applies a refused end of a range once the other end fits', async () => {
    const user = openAt('/discover/browse?type=movie&from=1990-01-01&to=1999-12-31');
    const more = await openMore(user);
    const [from, to] = [more.getByLabelText('Released from'), more.getByLabelText('Released until')];
    fireEvent.change(from, { target: { value: '2005-01-01' } });
    fireEvent.blur(from);
    expect(await more.findByText('The start of this range is after its end.')).toBeVisible();
    expect(asked()).toEqual({ from: '1990-01-01', to: '1999-12-31' });

    fireEvent.change(to, { target: { value: '2010-12-31' } });
    fireEvent.blur(to);
    await waitFor(() => expect(asked()).toEqual({ from: '2005-01-01', to: '2010-12-31' }));
    expect(more.queryByRole('alert')).toBeNull();
    expect(from).toHaveValue('2005-01-01');
  });

  it('forgets a refused end when the filters are cleared', async () => {
    const user = openAt('/discover/browse?type=movie&minRuntime=90');
    const more = await openMore(user);
    const longest = more.getByRole('textbox', { name: 'Longest, in minutes' });
    await user.type(longest, '60{Enter}');
    expect(await more.findByRole('alert')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(longest).toHaveValue(''));
    expect(more.queryByRole('alert')).toBeNull();
  });

  it('adds no step for the back button when nothing changes', async () => {
    const user = openAt('/discover/browse?type=movie&minRuntime=90&maxRuntime=120');
    const more = await openMore(user);
    const steps = window.history.length;
    const shortest = more.getByRole('textbox', { name: 'Shortest, in minutes' });
    await user.clear(shortest);
    await user.type(shortest, '200{Enter}');
    await user.tab();
    expect(await more.findByRole('alert')).toBeVisible();
    // The type that is on already keeps the length, which another one would not.
    await user.click(screen.getByRole('button', { name: 'Movies' }));
    expect(address()).toBe('/discover/browse?type=movie&minRuntime=90&maxRuntime=120');
    expect(window.history.length).toBe(steps);
  });

  it('takes no more keywords than the address can have', async () => {
    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const user = openAt(`/discover/browse?type=movie&withoutKeywords=${ids.join(',')}`);
    const more = await openMore(user);
    const picker = more.getByRole('searchbox', { name: 'Leave out a keyword' });
    await user.type(picker, 'novel');
    await user.click(await more.findByRole('button', { name: 'heist' }));
    await waitFor(() => expect(asked()).toEqual({ withoutKeywords: [...ids, 10].join(',') }));
    expect(await more.findByText('10 keywords are the most. Take one off to add another.')).toBeVisible();
    expect(picker).toHaveFocus();
    await user.type(picker, 'novel');
    expect(picker).toHaveValue('');
    expect(more.getByRole('searchbox', { name: 'Add a keyword' })).not.toHaveAttribute('readonly');

    await user.click(screen.getByRole('button', { name: 'Remove filter: Without heist' }));
    await waitFor(() => expect(picker).not.toHaveAttribute('readonly'));
  });

  it('finds keywords to include and to leave out', async () => {
    const user = openAt('/discover/browse?type=movie');
    const more = await openMore(user);
    await user.type(more.getByRole('searchbox', { name: 'Add a keyword' }), 'novel');
    await user.click(await more.findByRole('button', { name: 'heist' }));
    await waitFor(() => expect(asked()).toEqual({ keywords: '10' }));
    expect(api.discoverKeywords).toHaveBeenLastCalledWith('novel');
    expect(more.getByRole('searchbox', { name: 'Add a keyword' })).toHaveFocus();
    expect(await heading('Movies with the keyword “heist”')).toBeVisible();

    await user.type(more.getByRole('searchbox', { name: 'Leave out a keyword' }), 'novel');
    await user.click(await more.findByRole('button', { name: 'based on novel' }));
    await waitFor(() => expect(asked()).toEqual({ keywords: '10', withoutKeywords: '818' }));
    expect(inUse()).toEqual(['heist', 'Without based on novel', 'Clear filters']);
    // Their names were known from the search.
    expect(api.discoverKeyword).not.toHaveBeenCalled();
  });

  it('offers age ratings for movies, and the status for series', async () => {
    const user = openAt('/discover/browse?type=movie');
    const more = await openMore(user);
    await user.selectOptions(await more.findByRole('combobox', { name: 'Age rating' }), 'PG');
    await waitFor(() => expect(asked()).toEqual({ rating: 'PG' }));
    expect(more.queryByRole('combobox', { name: 'Status' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Series' }));
    await waitFor(() => expect(asked()).toEqual({}));
    const ofSeries = within(screen.getByRole('region', { name: 'More filters' }));
    expect(ofSeries.queryByRole('combobox', { name: 'Age rating' })).toBeNull();
    await user.selectOptions(ofSeries.getByRole('combobox', { name: 'Status' }), 'Ended');
    await waitFor(() => expect(asked()).toEqual({ status: 'ended' }));
  });

  it('ignores an age rating of another region', async () => {
    openAt('/discover/browse?type=movie&rating=FSK12&genre=18');
    expect(await heading('Drama movies')).toBeVisible();
    await waitFor(() => expect(asked()).toEqual({ genre: '18' }));
    expect(vi.mocked(api.discoverBrowse).mock.calls.some(([, filters]) => filters?.rating)).toBe(false);
  });

  it.each([
    ['type=movie&studio=3', 'Movies from Pixar'],
    ['type=series&network=49', 'Series on HBO'],
    ['type=series&keywords=10', 'Series with the keyword “heist”'],
  ])('names the page %s "%s"', async (query, name) => {
    openAt(`/discover/browse?${query}`);
    expect(await heading(name)).toBeVisible();
  });

  it('says when nothing matches, and whose data the streaming services are', async () => {
    vi.mocked(api.discoverBrowse).mockResolvedValue(page());
    openAt('/discover/browse?type=movie&service=8');
    expect(await screen.findByText(/^Nothing matches all of these\./)).toBeVisible();
    expect(screen.getByText('0 movies')).toBeVisible();
    expect(screen.getByText(/Streaming information comes from JustWatch\.$/)).toBeVisible();
  });

  it('says that the number has the hidden titles in it', async () => {
    openAt('/discover/browse?type=movie&hide=true');
    expect(await screen.findByText('1 movie, hidden ones included')).toBeVisible();
  });

  it('are linked from the pop-up of a title', async () => {
    vi.mocked(api.discoverTitle).mockResolvedValue(
      detail('Decoy', {
        type: 'series', studios: [{ id: 3, name: 'Pyramid' }], networks: [{ id: 49, name: 'HBO' }],
        keywords: [{ id: 10, name: 'heist' }],
      }),
    );
    openAt('/discover/series/5');
    const popUp = within(await screen.findByRole('dialog', { name: 'Decoy' }));
    for (const [name, query] of [['Pyramid', 'studio=3'], ['HBO', 'network=49'], ['heist', 'keywords=10']]) {
      expect(popUp.getByRole('link', { name })).toHaveAttribute('href', `/discover/browse?type=series&${query}`);
    }
  });
});

describe('the pop-up of a title', () => {
  it('opens over the page with its facts, people, trailer and similar titles', async () => {
    vi.mocked(api.discoverTitle).mockResolvedValue(
      detail('Sunrise', {
        overview: 'A song of two humans.', genres: [{ id: 18, name: 'Drama' }], runtimeMinutes: 94,
        makers: [{ tmdbId: 1, name: 'F. W. Murnau', photoUrl: null }],
        cast: [{ tmdbId: 2, name: 'Janet Gaynor', photoUrl: null, character: 'The Wife' }],
        trailerUrl: 'https://www.youtube.com/watch?v=abc', recommendations: [METROPOLIS],
      }),
    );
    const user = openAt('/discover');
    await user.click(await screen.findByRole('link', { name: /^Sunrise/ }));
    const popUp = within(await screen.findByRole('dialog', { name: 'Sunrise' }));
    expect(address()).toBe(`/discover/movie/${SUNRISE.tmdbId}`);
    for (const text of ['Not in your library yet', 'A song of two humans.', '1927 movie', 'Drama', '1 h 34 min',
      'Scored 8.1 by TMDB users', 'Janet Gaynor', 'The Wife', 'F. W. Murnau', 'Director']) {
      expect(popUp.getByText(text)).toBeVisible();
    }
    expect(popUp.getByRole('link', { name: /Watch trailer/ })).toHaveAttribute(
      'href', 'https://www.youtube.com/watch?v=abc',
    );
    expect(popUp.getByRole('link', { name: /^Metropolis/ })).toHaveAttribute('href', '/movies/metropolis');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(address()).toBe('/discover'));
  });

  it('becomes the one of the library for a title that is in it', async () => {
    vi.mocked(api.discoverTitle).mockResolvedValue(
      detail('Metropolis', {
        status: 'available', libraryId: 'metropolis',
        makers: [{ tmdbId: 3, name: 'Fritz Lang', photoUrl: null }],
      }),
    );
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(LIBRARY_MOVIE);
    openAt('/discover/movie/19');
    const popUp = within(await screen.findByRole('dialog', { name: 'Metropolis' }));
    await waitFor(() => expect(address()).toBe('/movies/metropolis'));
    expect(await popUp.findByText('Fritz Lang')).toBeVisible();
  });

  it('says when it fails', async () => {
    vi.mocked(api.discoverTitle).mockRejectedValue(FAILED);
    openAt('/discover/movie/5');
    expect(await screen.findByText('Could not load this title.', {}, RETRIED)).toBeVisible();
  });
});

describe('a title that changes in the pop-up of the library', () => {
  const inLibrary = { tmdbId: 19, libraryId: 'metropolis' };

  beforeEach(() => {
    signIn('admin');
    vi.mocked(api.movieLibraryDetail).mockResolvedValue(LIBRARY_MOVIE);
    vi.mocked(api.discoverTitle).mockResolvedValue(detail('Metropolis', { ...inLibrary, status: 'available' }));
  });

  it('is new again after its match went to another title, and opens as that', async () => {
    vi.mocked(api.discoverTrending).mockResolvedValue(
      page(title('Metropolis', { ...inLibrary, status: 'available' })),
    );
    vi.mocked(api.movieMetadataSearch).mockResolvedValue([
      { tmdbId: 20, title: 'Metropolis Refound', originalTitle: null, overview: null, posterUrl: null, releaseDate: '2010-01-01' },
    ]);
    vi.mocked(api.identifyMovieTmdbId).mockImplementation(async () => {
      vi.mocked(api.movieLibraryDetail).mockResolvedValue({ ...LIBRARY_MOVIE, tmdbId: 20 });
      vi.mocked(api.discoverTrending).mockResolvedValue(page(title('Metropolis', { tmdbId: 19 })));
      return { movieId: 'metropolis', tmdbId: 20 };
    });
    const user = openAt('/discover');
    await user.click(await screen.findByRole('link', { name: /^Metropolis/ }));
    await waitFor(() => expect(api.discoverTitle).toHaveBeenCalledWith('movie', '19'));
    await user.click(await screen.findByRole('button', { name: 'Replace match' }));
    await user.click(screen.getByRole('button', { name: 'Search TMDB' }));
    await user.click(await screen.findByRole('button', { name: /^Use this/ }));
    await user.click(
      within(screen.getByRole('group', { name: /^Replace the match with/ })).getByRole('button', { name: 'Replace match' }),
    );
    expect(await screen.findByText(/^Match saved\./)).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /^Metropolis/ })).toHaveAttribute('href', '/discover/movie/19'),
    );

    // What was loaded for the old match still names the library's movie.
    let answer = (_: DiscoverTitleDetailDto) => {};
    vi.mocked(api.discoverTitle).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await user.click(screen.getByRole('link', { name: /^Metropolis/ }));
    expect(await screen.findByText('Loading title…')).toBeVisible();
    expect(address()).toBe('/discover/movie/19');
    answer(detail('Metropolis', { tmdbId: 19 }));
    expect(await screen.findByText('Not in your library yet')).toBeVisible();
    expect(address()).toBe('/discover/movie/19');
  });

  it('loads its status again once its download has started', async () => {
    vi.mocked(api.movieLibraryDetail).mockResolvedValue({ ...LIBRARY_MOVIE, filePath: null });
    vi.mocked(api.discoverTrending).mockResolvedValue(
      page(title('Metropolis', { ...inLibrary, status: 'missing' })),
    );
    vi.mocked(api.getWanted).mockImplementation(async () => {
      vi.mocked(api.wantedGets).mockResolvedValue({ items: [{ id: 'metropolis', state: 'grabbed', reason: null }] });
      return { id: 'metropolis', state: 'searching', reason: null };
    });
    const user = openAt('/discover');
    await user.click(await screen.findByRole('link', { name: /^Metropolis/ }));
    await user.click(await screen.findByRole('button', { name: /^Get/ }));
    const before = vi.mocked(api.discoverTrending).mock.calls.length;
    // The state of a search is looked up every two seconds.
    await waitFor(
      () => expect(vi.mocked(api.discoverTrending).mock.calls.length).toBeGreaterThan(before),
      { timeout: 4000 },
    );
  });
});

describe('titles that are not in the library, on the other pages', () => {
  it('come after the series and movies on Home', async () => {
    const item = { kind: 'movie' as const, id: 'm', tmdbId: null, title: 'Nosferatu', year: 1922, creator: null, artworkUrl: null, posterUrl: null };
    vi.mocked(api.home).mockResolvedValue({
      featured: null, continue: { failed: false, items: [] }, needsMediaServer: false,
      rows: [
        { id: 'recent-movies', failed: false, items: [item] },
        { id: 'recent-albums', failed: false, items: [{ ...item, kind: 'album' }] },
      ],
    });
    openAt('/');
    const news = await row('Discover something new');
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label') ??
      within(region).getByRole('heading').textContent)).toEqual([
      'Recently added movies', 'Discover something new', 'Recently added albums',
    ]);
    expect(within(news).queryByText('Metropolis')).toBeNull();
    expect(within(news).getByText('Sunrise')).toBeVisible();
    expect(within(news).getByRole('link', { name: 'Discover more' })).toHaveAttribute('href', '/discover');
  });

  it('are found by the search, next to those in the library', async () => {
    vi.mocked(api.discoverSearch).mockResolvedValue(searchResult([METROPOLIS, SUNRISE]));
    openAt('/search?q=sun');
    const found = within(await row('Not in your library yet'));
    expect(found.getByText('Sunrise')).toBeVisible();
    expect(found.queryByText('Metropolis')).toBeNull();
    expect(vi.mocked(api.discoverSearch).mock.calls.map(([q]) => q)).toEqual(['sun']);
  });

  it('say when someone requested them, and are still not in the library', async () => {
    const requested = title('Nosferatu', { status: 'requested' });
    vi.mocked(api.discoverSearch).mockResolvedValue(searchResult([requested]));
    openAt('/search?q=nos');
    const found = within(await row('Not in your library yet'));
    expect(found.getByRole('link', { name: /^Nosferatu/ })).toHaveAttribute(
      'href', `/discover/movie/${requested.tmdbId}`,
    );
    expect(found.getByText('Requested')).toBeVisible();
  });

  it('follow the movies, until those are searched', async () => {
    const user = openAt('/movies');
    expect(within(await row('Not in your library yet')).getByText('The Gold Rush')).toBeVisible();
    await user.type(screen.getByRole('searchbox'), 'dune');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Not in your library yet' })).toBeNull());
  });

  it('stay away without a TMDB key', async () => {
    vi.mocked(api.discoverSearch).mockRejectedValue(UNCONFIGURED);
    openAt('/search?q=sun');
    await heading('Results for “sun”');
    await waitFor(() => expect(api.discoverSearch).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Not in your library yet' })).toBeNull();
  });
});

describe('the page of a person', () => {
  it('has their life and their titles by what they did', async () => {
    const pirate = title('The Black Pirate', { releaseDate: '1926-03-08' });
    vi.mocked(api.discoverPerson).mockResolvedValue({
      ...FAIRBANKS, biography: 'He did his own stunts.', birthday: '1883-05-23', deathday: '1939-12-12',
      acting: [{ ...METROPOLIS, role: 'The Duke' }],
      crew: [{ ...pirate, role: 'Producer, Story' }],
    });
    openAt('/discover/person/77');
    expect(await heading('Douglas Fairbanks')).toBeVisible();
    expect(document.title).toBe('Douglas Fairbanks · Mediarr');
    expect(screen.getByText('He did his own stunts.')).toBeVisible();
    expect(screen.getByText('Acting · Born May 23, 1883 · Died December 12, 1939')).toBeVisible();
    const acted = within(await row('Acted in'));
    expect(acted.getByText('The Duke')).toBeVisible();
    expect(acted.getByText('In your library')).toBeVisible();
    expect(acted.getByRole('link', { name: /^Metropolis/ })).toHaveAttribute('href', '/movies/metropolis');
    expect(within(await row('Worked on')).getByText('Producer, Story')).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Acted in', 'Worked on']);
    expect(screen.getByRole('link', { name: 'Back to Discover' })).toHaveAttribute('href', '/discover');
  });

  it('starts with the other work of someone who is not known for acting', async () => {
    vi.mocked(api.discoverPerson).mockResolvedValue({
      ...FAIRBANKS, knownFor: 'Directing',
      acting: [{ ...METROPOLIS, role: null }], crew: [{ ...SUNRISE, role: 'Director' }],
    });
    openAt('/discover/person/77');
    await row('Worked on');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Worked on', 'Acted in']);
  });

  it('works without a photo, a biography or titles', async () => {
    vi.mocked(api.discoverPerson).mockResolvedValue({ ...FAIRBANKS, knownFor: null });
    openAt('/discover/person/77');
    expect(await heading('Douglas Fairbanks')).toBeVisible();
    expect(screen.getByText('D')).toBeInTheDocument();
    expect(screen.getByText('TMDB lists no titles for this person.')).toBeVisible();
  });

  it('folds a long biography, and shows many titles in parts', async () => {
    vi.mocked(api.discoverPerson).mockResolvedValue({
      ...FAIRBANKS, biography: 'A long life. '.repeat(60),
      acting: Array.from({ length: 30 }, (_, i) => ({ ...title(`Film ${i}`), role: null })),
    });
    const user = openAt('/discover/person/77');
    const more = await screen.findByRole('button', { name: 'Read more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('30 titles, newest first')).toBeVisible();
    expect(screen.getAllByRole('link', { name: /^Film/ })).toHaveLength(24);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getAllByRole('link', { name: /^Film/ })).toHaveLength(30);
  });

  it.each([404, 400])('is "not found" when the server answers %s', async (status) => {
    vi.mocked(api.discoverPerson).mockRejectedValue(new ApiError(status, { error: 'x' }));
    openAt('/discover/person/0');
    expect(await screen.findByText('Page not found', {}, RETRIED)).toBeVisible();
  });

  it('says when it fails, or when there is no TMDB key', async () => {
    vi.mocked(api.discoverPerson).mockRejectedValue(FAILED);
    openAt('/discover/person/77');
    expect(await screen.findByText('Could not load this person.', {}, RETRIED)).toBeVisible();
    vi.mocked(api.discoverPerson).mockRejectedValue(UNCONFIGURED);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/TMDB is not set up/)).toBeVisible();
  });

  it('opens a title over itself', async () => {
    vi.mocked(api.discoverPerson).mockResolvedValue({ ...FAIRBANKS, acting: [{ ...SUNRISE, role: null }] });
    vi.mocked(api.discoverTitle).mockResolvedValue(detail('Sunrise'));
    const user = openAt('/discover/person/77');
    await user.click(await screen.findByRole('link', { name: /^Sunrise/ }));
    await screen.findByRole('dialog', { name: 'Sunrise' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(address()).toBe('/discover/person/77'));
  });
});

describe('the page of a collection', () => {
  const VOYAGES = {
    tmdbId: 5, name: 'Voyages Collection', overview: 'Journeys to impossible places.',
    titles: [METROPOLIS, SUNRISE],
  };

  it('lists every movie with its library status', async () => {
    vi.mocked(api.discoverCollection).mockResolvedValue(VOYAGES);
    openAt('/discover/collection/5');
    expect(await heading('Voyages Collection')).toBeVisible();
    expect(screen.getByText('2 movies, 1 in your library')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Metropolis' })).toHaveAttribute('href', '/movies/metropolis');
    expect(screen.getByText('In your library')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Sunrise' })).toHaveAttribute('href', `/discover/movie/${SUNRISE.tmdbId}`);
    expect(screen.getByText('Not in your library yet')).toBeVisible();
  });

  it('goes when movies are hidden', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['movies'] });
    vi.mocked(api.discoverCollection).mockResolvedValue(VOYAGES);
    openAt('/discover/collection/5');
    expect(await screen.findByText('Page not found')).toBeVisible();
    expect(document.title).toBe('Page not found · Mediarr');
  });
});

describe('everyone who worked on a title', () => {
  it('is listed by what they did, and leads back to the title', async () => {
    vi.mocked(api.discoverCredits).mockResolvedValue({
      title: DECOY,
      creators: [{ tmdbId: 1, name: 'Frank', photoUrl: null }],
      cast: [{ tmdbId: 2, name: 'Beverly', photoUrl: null, character: 'Casey' }],
      crew: [{ department: 'Directing', people: [{ tmdbId: 1, name: 'Frank', photoUrl: null, jobs: ['Director', 'Assistant'] }] }],
    });
    openAt(`/discover/series/${DECOY.tmdbId}/credits`);
    expect(await heading('Cast and crew of Decoy')).toBeVisible();
    expect(api.discoverCredits).toHaveBeenCalledWith('series', String(DECOY.tmdbId));
    expect(within(await row('Cast')).getByRole('link', { name: 'Beverly Casey' })).toHaveAttribute('href', '/discover/person/2');
    expect(within(await row('Directing')).getByText('Director, Assistant')).toBeVisible();
    expect(await row('Created by')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to Decoy' })).toHaveAttribute('href', `/discover/series/${DECOY.tmdbId}`);
  });
});

describe('the place on a page below Discover', () => {
  it('is the top when a link leads there, and is left alone on the way back', async () => {
    vi.mocked(api.discoverCredits).mockResolvedValue({
      title: DECOY, creators: [], crew: [],
      cast: [{ tmdbId: 77, name: 'Douglas Fairbanks', photoUrl: null, character: null }],
    });
    vi.mocked(api.discoverPerson).mockResolvedValue({ ...FAIRBANKS, acting: [{ ...SUNRISE, role: null }] });
    vi.mocked(api.discoverTitle).mockResolvedValue(detail('Sunrise'));
    const page = document.documentElement;
    const user = openAt(`/discover/series/${DECOY.tmdbId}/credits`);
    const person = await screen.findByRole('link', { name: /^Douglas Fairbanks/ });
    page.scrollTop = 900;
    await user.click(person);
    await heading('Douglas Fairbanks');
    expect(page.scrollTop).toBe(0);

    // A pop-up over the page doesn't move it.
    page.scrollTop = 300;
    await user.click(await screen.findByRole('link', { name: /^Sunrise/ }));
    await screen.findByRole('dialog', { name: 'Sunrise' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(address()).toBe('/discover/person/77'));
    expect(page.scrollTop).toBe(300);

    // The browser puts this one back itself.
    act(() => window.history.back());
    await heading('Cast and crew of Decoy');
    expect(page.scrollTop).toBe(300);
  });
});

describe('what the pop-up of a title leads to', () => {
  it('is its collection, its people and similar titles', async () => {
    vi.mocked(api.discoverTitle).mockResolvedValue(
      detail('Sunrise', {
        tmdbId: 631, collection: { tmdbId: 5, name: 'Voyages Collection' }, similar: [DECOY],
        cast: [{ tmdbId: 2, name: 'Janet Gaynor', photoUrl: null, character: 'The Wife' }],
      }),
    );
    openAt('/discover/movie/631');
    const popUp = within(await screen.findByRole('dialog', { name: 'Sunrise' }));
    expect(popUp.getByRole('link', { name: 'Go to Voyages Collection' })).toHaveAttribute('href', '/discover/collection/5');
    expect(popUp.getByRole('link', { name: /^Janet Gaynor/ })).toHaveAttribute('href', '/discover/person/2');
    expect(popUp.getByRole('link', { name: 'All cast and crew' })).toHaveAttribute('href', '/discover/movie/631/credits');
    expect(popUp.getByRole('heading', { name: 'Similar titles' })).toBeVisible();
    expect(popUp.getByRole('link', { name: /^Decoy/ })).toBeVisible();
  });

  it('loads the episodes of a season once that is opened', async () => {
    vi.mocked(api.discoverTitle).mockResolvedValue(
      detail('Decoy', {
        type: 'series', tmdbId: 40,
        seasons: [{ seasonNumber: 1, episodeCount: 39 }, { seasonNumber: 0, episodeCount: null }],
      }),
    );
    vi.mocked(api.discoverSeason).mockResolvedValue({
      episodes: [
        { episodeNumber: 1, title: 'Stranglehold', airDate: '1957-10-14' },
        { episodeNumber: 2, title: null, airDate: '2999-01-08' },
        { episodeNumber: 3, title: 'The Red Clown', airDate: null },
      ],
    });
    const user = openAt('/discover/series/40');
    const season = await screen.findByRole('button', { name: 'Season 1 39 episodes' });
    expect(screen.getByRole('button', { name: 'Specials' })).toBeVisible();
    expect(api.discoverSeason).not.toHaveBeenCalled();
    await user.click(season);
    expect(await screen.findByText('Stranglehold')).toBeVisible();
    expect(vi.mocked(api.discoverSeason).mock.calls).toEqual([[40, 1]]);
    expect(screen.getByText('Aired October 14, 1957')).toBeVisible();
    expect(screen.getByText('Airs January 8, 2999')).toBeVisible();
    expect(screen.getByText('No air date yet')).toBeVisible();
    await user.click(season);
    expect(screen.queryByText('Stranglehold')).toBeNull();
  });
});

describe('the search', () => {
  it('finds people', async () => {
    vi.mocked(api.discoverSearch).mockResolvedValue(
      searchResult([], [{ tmdbId: 77, name: 'Douglas Fairbanks', photoUrl: null, knownFor: 'Acting' }]),
    );
    openAt('/search?q=douglas');
    expect(within(await row('People')).getByRole('link', { name: /^Douglas Fairbanks Acting/ })).toHaveAttribute(
      'href', '/discover/person/77',
    );
  });

  it('finds a title by its id, in the library too', async () => {
    vi.mocked(api.discoverSearch).mockResolvedValue(searchResult([METROPOLIS]));
    openAt('/search?q=imdb:tt0017136');
    expect(within(await row('Found by ID')).getByText('Metropolis')).toBeVisible();
    expect(api.search).not.toHaveBeenCalled();
  });

  it('says when no title has the id', async () => {
    openAt('/search?q=tmdb:5');
    expect(await screen.findByText('TMDB has no movie or series with this ID.')).toBeVisible();
  });

  it('looks for the words in the library when Discover is hidden', async () => {
    vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: ['discover'] });
    openAt('/search?q=tmdb:5');
    await waitFor(() => expect(api.search).toHaveBeenCalled());
    expect(api.discoverSearch).not.toHaveBeenCalled();
  });
});
