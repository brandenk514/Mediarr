import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type {
  DiscoverTitleDetailDto,
  DiscoverTitleDto,
  MediaRequestDto,
  MovieLibraryDetailDto,
  TvSeriesSummaryDto,
  UserDto,
} from '@mediarr/shared';
import App from '../App';
import { api, ApiError } from '../lib/api';

/** Requesting titles, and deciding on that (#344). */

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      moduleVisibility: vi.fn(),
      home: vi.fn(),
      requests: vi.fn(),
      createRequest: vi.fn(),
      cancelRequest: vi.fn(),
      approveRequest: vi.fn(),
      declineRequest: vi.fn(),
      undoRequest: vi.fn(),
      progressLookup: vi.fn(),
      discoverTrending: vi.fn(),
      discoverUpcoming: vi.fn(),
      discoverBrowse: vi.fn(),
      discoverGenres: vi.fn(),
      discoverTitle: vi.fn(),
      discoverCollection: vi.fn(),
      movieLibraryDetail: vi.fn(),
      movieGrabs: vi.fn(),
      movieQualityProfiles: vi.fn(),
      setMovieQualityProfile: vi.fn(),
      removeMovie: vi.fn(),
      tvSeriesSummary: vi.fn(),
      tvSeriesSeason: vi.fn(),
      tvSeriesGrabs: vi.fn(),
      qualityProfiles: vi.fn(),
      setSeriesQualityProfile: vi.fn(),
      titleProgress: vi.fn(),
      seriesProgress: vi.fn(),
      wantedGets: vi.fn(),
    },
  };
});

const SAM = { id: 'sam', username: 'sam' };
const ALEX = { id: 'alex', username: 'alex' };
const NEW: Pick<DiscoverTitleDto, 'status' | 'libraryId'> = { status: 'not_in_library', libraryId: null };

/** A small server: what was requested, and what TMDB has. */
let requests: MediaRequestDto[];
let titles: DiscoverTitleDto[];
let me: UserDto;
/** The most requests that one answer has. */
let pageMax: number;

function title(tmdbId: number, name: string, more: Partial<DiscoverTitleDto> = {}): DiscoverTitleDto {
  return {
    type: 'movie', tmdbId, title: name, overview: null, posterUrl: null, backdropUrl: null,
    backdropUrlLarge: null, releaseDate: '1927-03-06', score: null, ...NEW, ...more,
  };
}

let minutes = 0;
function request(tmdbId: number, name: string, more: Partial<MediaRequestDto> = {}): MediaRequestDto {
  minutes += 1;
  return {
    id: `r${tmdbId}`, module: 'movies', providerId: String(tmdbId), tmdbId, title: name,
    creator: null, year: 1927, posterUrl: null, profileName: null,
    status: 'pending', requestedBy: SAM, decidedBy: null, decidedAt: null, libraryStatus: 'requested',
    libraryId: null,
    // The later ones are older.
    requestedAt: new Date(Date.UTC(2020, 0, 2, 12) - minutes * 60_000).toISOString(), ...more,
  };
}

const approved = (tmdbId: number, name: string, more: Partial<MediaRequestDto> = {}) =>
  request(tmdbId, name, {
    status: 'approved', libraryStatus: 'missing', libraryId: `m${tmdbId}`, ...more,
  });

const isReady = ({ libraryStatus }: MediaRequestDto) =>
  ['available', 'partly_available'].includes(libraryStatus);
const isOnTheWay = ({ libraryStatus }: MediaRequestDto) =>
  ['missing', 'not_released'].includes(libraryStatus);

const refusal = (status: number, error: string) => new ApiError(status, { error });

function find(id: string): MediaRequestDto {
  const found = requests.find((one) => one.id === id);
  if (!found) throw refusal(404, 'not_found');
  return found;
}

function change(id: string, more: Partial<MediaRequestDto>): MediaRequestDto {
  const changed = { ...find(id), ...more };
  requests = requests.map((one) => (one.id === id ? changed : one));
  return changed;
}

/** What Discover says about a title follows from the requests. */
function shown(one: DiscoverTitleDto): DiscoverTitleDto {
  const asked = requests.find(({ tmdbId, status }) => tmdbId === one.tmdbId && status !== 'declined');
  if (!asked) return one;
  return asked.status === 'pending'
    ? { ...one, status: 'requested' }
    : { ...one, status: 'missing', libraryId: asked.libraryId };
}

const mountCache = vi.spyOn(QueryClient.prototype, 'mount');
afterEach(() => (mountCache.mock.contexts as QueryClient[]).forEach((client) => client.clear()));

function openAs(role: UserDto['role'], address: string) {
  me = { id: role === 'admin' ? 'alex' : 'sam', username: role === 'admin' ? 'alex' : 'sam', role, createdAt: '' };
  window.history.pushState(null, '', address);
  render(<App />);
  return userEvent.setup();
}

/** Lets the answers of one call wait; they have what is true once they are let go. */
function holdBack<Args extends unknown[], T>(call: Mock<(...args: Args) => Promise<T>>) {
  const answer = call.getMockImplementation()!;
  let gate: Promise<void> | null = null;
  let open = () => {};
  let waiting = 0;
  call.mockImplementation(async (...args) => {
    if (gate !== null) {
      waiting += 1;
      await gate;
    }
    return answer(...args);
  });
  return {
    waiting: () => waiting,
    start: () => {
      gate = new Promise((resolve) => {
        open = resolve;
      });
    },
    release: () => {
      gate = null;
      open();
    },
  };
}

const button = (name: string) => screen.findByRole('button', { name });
const noButton = (name: string | RegExp) =>
  waitFor(() => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument());
const says = (text: string) => waitFor(() => expect(
  screen.getAllByRole('status').map((status) => status.textContent),
).toContain(text));
const group = async (name: string) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('section')!);

beforeEach(() => {
  Object.values(api).forEach((call) => vi.mocked(call).mockReset());
  requests = [];
  pageMax = 200;
  titles = [title(1, 'Sunrise'), title(2, 'Wings')];
  vi.mocked(api.me).mockImplementation(async () => ({ user: me }));
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.requests).mockImplementation(async ({ scope, status, library, limit = 200, offset = 0 }) => {
    if (scope === 'all' && me.role !== 'admin') throw refusal(403, 'forbidden');
    const all = requests.filter(
      (one) =>
        one.status === status &&
        (scope === 'all' || one.requestedBy.id === me.id) &&
        (library === undefined || (library === 'ready' ? isReady(one) : isOnTheWay(one))),
    );
    return { requests: all.slice(offset, offset + Math.min(limit, pageMax)), total: all.length };
  });
  vi.mocked(api.createRequest).mockImplementation(async (wanted) => {
    if (!('tmdbId' in wanted)) throw refusal(400, 'invalid_request');
    const { tmdbId } = wanted;
    const { title: name } = titles.find((one) => one.tmdbId === tmdbId)!;
    const isAdmin = me.role === 'admin';
    const by = { requestedBy: { id: me.id, username: me.username } };
    const made = isAdmin ? approved(tmdbId, name, by) : request(tmdbId, name, by);
    requests = [made, ...requests];
    return { request: made, approvalError: null };
  });
  vi.mocked(api.cancelRequest).mockImplementation(async (id) => {
    requests = requests.filter((one) => one.id !== id);
  });
  vi.mocked(api.approveRequest).mockImplementation(async (id) =>
    change(id, { status: 'approved', libraryStatus: 'missing', libraryId: 'new' }),
  );
  vi.mocked(api.declineRequest).mockImplementation(async (id) => change(id, { status: 'declined' }));
  vi.mocked(api.undoRequest).mockImplementation(async (id) =>
    change(id, { status: 'pending', libraryStatus: 'requested', libraryId: null }),
  );
  vi.mocked(api.progressLookup).mockResolvedValue({ titles: [] });
  const page = async () => ({ page: 1, totalPages: 1, titles: titles.map(shown) });
  vi.mocked(api.discoverTrending).mockImplementation(page);
  vi.mocked(api.discoverUpcoming).mockResolvedValue({ page: 1, totalPages: 1, titles: [] });
  vi.mocked(api.discoverBrowse).mockResolvedValue({ page: 1, totalPages: 1, totalTitles: 0, titles: [] });
  vi.mocked(api.discoverGenres).mockResolvedValue({ movie: [], series: [] });
  vi.mocked(api.discoverTitle).mockImplementation(
    async (_type, id): Promise<DiscoverTitleDetailDto> => ({
      ...shown(titles.find(({ tmdbId }) => String(tmdbId) === id)!),
      genres: [], runtimeMinutes: null, seasonCount: null, makers: [], cast: [], trailerUrl: null,
      collection: null, seasons: [], recommendations: [], similar: [], studios: [], networks: [], keywords: [],
    }),
  );
  const profiles = [
    {
      id: 'hd', name: 'HD', isDefault: false, qualities: [], upgradeAllowed: false, createdAt: '',
    },
  ];
  const inLibrary = {
    title: 'Metropolis', tmdbId: 3, overview: null, path: null, posterUrl: null, backdropUrl: null,
    backdropUrlLarge: null, monitored: true, qualityProfileId: null, qualityProfileName: null,
  };
  vi.mocked(api.movieQualityProfiles).mockResolvedValue(profiles);
  vi.mocked(api.qualityProfiles).mockResolvedValue(profiles);
  vi.mocked(api.movieGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.tvSeriesGrabs).mockResolvedValue({ grabs: [] });
  vi.mocked(api.wantedGets).mockResolvedValue({ items: [] });
  vi.mocked(api.titleProgress).mockRejectedValue(refusal(404, 'not_found'));
  vi.mocked(api.seriesProgress).mockRejectedValue(refusal(404, 'not_found'));
  vi.mocked(api.movieLibraryDetail).mockImplementation(async (id) => ({
    ...inLibrary, id, year: 1927, filePath: null, released: true, quality: null, sortTitle: null,
    mediaItemId: null, createdAt: '', collectionId: null, collectionName: null, collectionMonitored: null,
  }) as MovieLibraryDetailDto);
  vi.mocked(api.tvSeriesSummary).mockImplementation(async (id) => ({
    ...inLibrary, id, status: null, network: null, firstAiredAt: null, bestQuality: null,
    stats: { total: 0, aired: 0, withFile: 0, missing: 0 }, seasons: [], newestSeason: null,
  }) as TvSeriesSummaryDto);
  vi.mocked(api.home).mockResolvedValue({
    featured: null, rows: [], continue: { failed: false, items: [] }, needsMediaFolder: false,
  });
});

describe('the Request button', () => {
  it('requests a title and takes that back, on its tile', async () => {
    const user = openAs('user', '/discover');
    (await button('Request Sunrise')).focus();
    await user.keyboard('{Enter}');
    await says('Sunrise requested. An admin needs to approve it.');
    expect(api.createRequest).toHaveBeenCalledWith({ module: 'movies', tmdbId: 1 });
    const cancel = await button('Cancel request for Sunrise');
    expect(cancel).toHaveFocus();
    expect(screen.getByText('Requested')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Request Wings' })).toBeVisible();

    await waitFor(() => expect(cancel).toHaveAttribute('aria-disabled', 'false'));
    await user.click(cancel);
    await says('Request for Sunrise cancelled.');
    expect(await button('Request Sunrise')).toBeVisible();
    expect(screen.queryByText('Requested')).not.toBeInTheDocument();
  });

  it.each([
    ['requests', 'Discover'],
    ['Discover', 'requests'],
  ])('keeps its place and the focus when %s load before %s', async (_first, last) => {
    const user = openAs('user', '/discover');
    const hold =
      last === 'Discover' ? holdBack(vi.mocked(api.discoverTrending)) : holdBack(vi.mocked(api.requests));
    async function press(name: string, after: string) {
      const pressed = await button(name);
      pressed.focus();
      hold.start();
      const before = hold.waiting();
      await user.keyboard('{Enter}');
      // What is not held back has loaded again.
      await waitFor(() => expect(hold.waiting()).toBeGreaterThan(before));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(screen.getByRole('button', { name })).toBe(pressed);
      expect(pressed).toHaveFocus();
      expect(pressed).toHaveAttribute('aria-disabled', 'true');
      hold.release();
      const next = await button(after);
      expect(next).toHaveFocus();
      await waitFor(() => expect(next).toHaveAttribute('aria-disabled', 'false'));
    }
    await press('Request Sunrise', 'Cancel request for Sunrise');
    await press('Cancel request for Sunrise', 'Request Sunrise');
  });

  it('lets an admin approve one that is far down the list', async () => {
    pageMax = 1;
    requests = [request(2, 'Wings'), request(3, 'Faust'), request(1, 'Sunrise')];
    openAs('admin', '/discover');
    expect(await button('Approve Sunrise')).toBeVisible();
    expect(await button('Account, signed in as alex, 3 requests to approve')).toBeVisible();
  });

  it('is not there for a title that someone else requested', async () => {
    requests = [request(1, 'Sunrise', { requestedBy: ALEX })];
    openAs('user', '/discover');
    expect(await screen.findByText('Requested')).toBeVisible();
    expect(await button('Request Wings')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Sunrise/ })).not.toBeInTheDocument();
  });

  it('says so when someone else was faster, and shows that', async () => {
    const user = openAs('user', '/discover');
    const wanted = await button('Request Sunrise');
    requests = [request(1, 'Sunrise', { requestedBy: ALEX })];
    vi.mocked(api.createRequest).mockRejectedValue(refusal(409, 'already_requested'));
    await user.click(wanted);
    await says('Someone has already requested this title.');
    await noButton('Request Sunrise');
    expect(screen.getByText('Requested')).toBeVisible();
  });

  it('lets an admin approve what others requested, and keeps the focus nearby', async () => {
    requests = [request(1, 'Sunrise')];
    const user = openAs('admin', '/discover');
    expect(await screen.findByText('Requested by sam')).toBeVisible();
    (await button('Approve Sunrise')).focus();
    await user.keyboard('{Enter}');
    await says('Sunrise approved.');
    expect(await screen.findByText('In your library, no file yet')).toBeVisible();
    await noButton(/Sunrise/);
    await waitFor(() => expect(screen.getByRole('link', { name: /^Sunrise/ })).toHaveFocus());
    expect(screen.getByRole('link', { name: /^Sunrise/ })).toHaveAttribute('href', '/movies/new');
  });

  it('approves a request of an admin at once', async () => {
    const user = openAs('admin', '/discover');
    await user.click(await button('Request Sunrise'));
    await says('Sunrise requested and approved.');
    expect(await screen.findByText('In your library, no file yet')).toBeVisible();
  });

  it('says why a request of an admin could not be approved', async () => {
    vi.mocked(api.createRequest).mockImplementation(async () => {
      requests = [request(1, 'Sunrise', { requestedBy: ALEX })];
      return { request: requests[0]!, approvalError: 'rate_limited' };
    });
    const user = openAs('admin', '/discover');
    await user.click(await button('Request Sunrise'));
    await says(
      'Sunrise is requested, but not approved yet. TMDB is getting too many requests right now. Try again in a minute.',
    );
    expect(await button('Approve Sunrise')).toBeVisible();
  });

  it('is on the large picture and in the pop-up', async () => {
    titles = [title(1, 'Sunrise', { backdropUrlLarge: '/wide.jpg' })];
    const user = openAs('user', '/discover');
    await user.click(await button('Request Sunrise'));
    expect(await button('Cancel request for Sunrise')).toHaveTextContent('Cancel request');
    expect(screen.getByText('Requested')).toBeVisible();
    await user.click(screen.getByRole('link', { name: 'More info' }));
    const popUp = within(await screen.findByRole('dialog', { name: 'Sunrise' }));
    expect(await popUp.findByText('Requested')).toBeVisible();
    await user.click(popUp.getByRole('button', { name: 'Cancel request for Sunrise' }));
    expect(await popUp.findByRole('button', { name: 'Request Sunrise' })).toBeVisible();
    expect(popUp.getByText('Not in your library yet')).toBeVisible();
  });

  it('is in the list of a collection', async () => {
    vi.mocked(api.discoverCollection).mockImplementation(async () => ({
      tmdbId: 9, name: 'Silents', overview: null, posterUrl: null, backdropUrl: null,
      titles: titles.map(shown),
    }));
    const user = openAs('user', '/discover/collection/9');
    await user.click(await button('Request Wings'));
    expect(await button('Cancel request for Wings')).toBeVisible();
    expect(screen.getByText('Requested')).toBeVisible();
  });
});

describe('the Requests page', () => {
  it('shows users their own requests, which they can cancel while they wait', async () => {
    requests = [
      request(1, 'Sunrise'),
      request(2, 'Wings', { requestedBy: ALEX }),
      approved(3, 'Metropolis'),
      approved(4, 'Northlight', { libraryStatus: 'not_released' }),
      approved(5, 'Nosferatu', { libraryStatus: 'available' }),
      // No longer in the library.
      approved(6, 'Faust', { libraryStatus: 'not_in_library', libraryId: null }),
    ];
    vi.mocked(api.progressLookup).mockResolvedValue({
      titles: [{
        type: 'movie', id: 'm5', played: false, progress: null, positionMs: null, durationMs: null,
        place: null, canPlay: true, episode: null,
      }],
    });
    const user = openAs('user', '/requests');
    const waiting = await group('1 waiting for approval');
    expect(waiting.getByText('1927 movie. You asked on January 2, 2020.')).toBeVisible();
    expect(waiting.queryByRole('button', { name: /Approve|Decline/ })).not.toBeInTheDocument();
    expect(waiting.getByRole('link', { name: 'Sunrise' })).toHaveAttribute('href', '/discover/movie/1');
    const onTheWay = await group('On the way');
    expect(onTheWay.getByRole('link', { name: 'Metropolis' })).toHaveAttribute('href', '/movies/m3');
    expect(onTheWay.getByText('Approved, no file yet')).toBeVisible();
    expect(onTheWay.getByText('Approved, not released yet')).toBeVisible();
    const ready = await group('Ready to play or read');
    expect(await ready.findByRole('link', { name: 'Play Nosferatu' })).toHaveAttribute('href', '/watch/movie/m5');
    expect(screen.queryByText('Wings')).not.toBeInTheDocument();
    expect(screen.queryByText('Faust')).not.toBeInTheDocument();
    // The count is for admins.
    expect(screen.getByRole('button', { name: 'Account, signed in as sam' })).toBeVisible();

    await user.click(waiting.getByRole('button', { name: 'Cancel request for Sunrise' }));
    const none = await screen.findByRole('heading', { name: 'Nothing is waiting for approval' });
    expect(screen.queryByText('Sunrise')).not.toBeInTheDocument();
    await waitFor(() => expect(none).toHaveFocus());
  });

  it('lets an admin decide, and undo that right away', async () => {
    requests = [request(1, 'Sunrise'), request(2, 'Wings', { requestedBy: ALEX })];
    const user = openAs('admin', '/requests');
    expect(await button('Account, signed in as alex, 2 requests to approve')).toBeVisible();
    await group('2 waiting for approval');
    expect(screen.getByText(/sam asked on January 2, 2020/)).toBeVisible();
    expect(screen.getByText(/You asked on January 2, 2020/)).toBeVisible();

    (await button('Decline Sunrise')).focus();
    await user.keyboard('{Enter}');
    let waiting = await group('1 waiting for approval');
    expect(waiting.getByText('Declined')).toBeVisible();
    expect(await button('Account, signed in as alex, 1 request to approve')).toBeVisible();
    const undo = waiting.getByRole('button', { name: 'Undo for Sunrise' });
    await waitFor(() => expect(undo).toHaveFocus());
    await waitFor(() => expect(undo).toHaveAttribute('aria-disabled', 'false'));
    await user.keyboard('{Enter}');
    await group('2 waiting for approval');
    expect(await button('Decline Sunrise')).toBeVisible();

    await user.click(await button('Approve Wings'));
    waiting = await group('1 waiting for approval');
    // Still in its place, and not in the next group as well.
    expect(waiting.getByText('Approved')).toBeVisible();
    expect(screen.getAllByText('Wings')).toHaveLength(1);
  });

  it('keeps a request whose approval failed, and says why', async () => {
    requests = [request(1, 'Sunrise')];
    vi.mocked(api.approveRequest).mockRejectedValueOnce(refusal(409, 'title_conflict'));
    const user = openAs('admin', '/requests');
    await user.click(await button('Approve Sunrise'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your library has a title without a TMDB match that may be this one. Identify that title first.',
    );
    await group('1 waiting for approval');
    const again = await button('Approve Sunrise');
    await waitFor(() => expect(again).toHaveAttribute('aria-disabled', 'false'));
    await user.click(again);
    expect(await button('Undo for Sunrise')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not put the focus on a button that nobody went to', async () => {
    requests = [request(1, 'Sunrise')];
    vi.mocked(api.approveRequest).mockRejectedValueOnce(refusal(502, 'timeout'));
    openAs('admin', '/requests');
    const approve = await button('Approve Sunrise');
    // As in Safari, where a click does not focus a button.
    fireEvent.click(approve);
    expect(await screen.findByRole('alert')).toHaveTextContent('TMDB did not answer.');
    await waitFor(() => expect(approve).toHaveAttribute('aria-disabled', 'false'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.body).toHaveFocus();
    fireEvent.click(approve);
    const undo = await button('Undo for Sunrise');
    await waitFor(() => expect(undo).toHaveAttribute('aria-disabled', 'false'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.body).toHaveFocus();
  });

  it('keeps an approval that can no longer be undone', async () => {
    requests = [request(1, 'Sunrise')];
    vi.mocked(api.undoRequest).mockRejectedValue(refusal(409, 'already_grabbed'));
    const user = openAs('admin', '/requests');
    await user.click(await button('Approve Sunrise'));
    const undo = await button('Undo for Sunrise');
    await waitFor(() => expect(undo).toHaveAttribute('aria-disabled', 'false'));
    await user.click(undo);
    expect(await screen.findByRole('alert')).toHaveTextContent(/already started/);
    expect(screen.getByText('Approved')).toBeVisible();
  });

  it('lets go of a request that was decided elsewhere', async () => {
    requests = [request(1, 'Sunrise'), request(2, 'Wings')];
    const user = openAs('admin', '/requests');
    const approve = await button('Approve Sunrise');
    requests = requests.slice(1);
    vi.mocked(api.approveRequest).mockRejectedValue(refusal(409, 'already_decided'));
    await user.click(approve);
    await says('This request was approved or declined in the meantime.');
    await group('1 waiting for approval');
    expect(screen.queryByText('Sunrise')).not.toBeInTheDocument();
  });

  it('approves all, and leaves out what fails', async () => {
    requests = [request(1, 'Sunrise'), request(2, 'Wings'), request(3, 'Faust')];
    vi.mocked(api.approveRequest).mockImplementation(async (id) => {
      if (id === 'r2') throw refusal(404, 'title_not_found');
      return change(id, { status: 'approved', libraryStatus: 'missing', libraryId: id });
    });
    const user = openAs('admin', '/requests');
    await user.click(await button('Approve all'));
    const waiting = await group('1 waiting for approval');
    expect(waiting.getAllByText('Approved')).toHaveLength(2);
    expect(waiting.getByRole('alert')).toHaveTextContent('TMDB no longer has this title.');
    expect(await button('Approve Wings')).toBeVisible();
    await noButton(/^Approv(e all|ing)/);
  });

  it('has everything that waits, and approves all of it', async () => {
    pageMax = 2;
    requests = [1, 2, 3, 4, 5].map((id) => request(id, `Movie ${id}`));
    const user = openAs('admin', '/requests');
    const waiting = await group('5 waiting for approval');
    expect(waiting.getAllByRole('listitem')).toHaveLength(5);
    await user.click(await button('Approve all'));
    await group('Nothing is waiting for approval');
    expect(vi.mocked(api.approveRequest).mock.calls.map(([id]) => id).sort()).toEqual([
      'r1', 'r2', 'r3', 'r4', 'r5',
    ]);
  });

  it('shows all that is on the way, however much is ready since', async () => {
    requests = [
      ...Array.from({ length: 101 }, (_, index) =>
        approved(index + 1, `Movie ${index + 1}`, { libraryStatus: 'available' }),
      ),
      approved(200, 'Never found'),
    ];
    openAs('user', '/requests');
    expect((await group('On the way')).getByText('Never found')).toBeVisible();
    expect(await button('Show older requests')).toBeVisible();
  });

  it('follows a title that is taken out of the library in its pop-up', async () => {
    requests = [approved(3, 'Metropolis'), approved(4, 'Faust')];
    vi.mocked(api.removeMovie).mockImplementation(async () => {
      change('r3', { libraryStatus: 'not_in_library', libraryId: null });
    });
    const user = openAs('admin', '/requests');
    await user.click(await screen.findByRole('link', { name: 'Metropolis' }));
    await user.click(await button('Remove from library'));
    await user.click(await button('Remove'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Metropolis')).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Faust' })).toBeVisible();
  });

  it.each([
    ['movie', 'Metropolis', approved(3, 'Metropolis')],
    ['series', 'Metropolis', approved(3, 'Metropolis', { module: 'tv' })],
  ])('follows a %s that is changed in its pop-up', async (_kind, name, one) => {
    requests = [one];
    const user = openAs('admin', '/requests');
    await user.click(await screen.findByRole('link', { name }));
    // A series has its controls on a tab of their own.
    if (one.module === 'tv') await user.click(await screen.findByRole('tab', { name: 'Manage' }));
    const profile = await screen.findByRole('combobox', { name: 'Quality profile' });
    await waitFor(() => expect(profile).toBeEnabled());
    change('r3', { libraryStatus: 'not_released' });
    await user.selectOptions(profile, 'HD');
    expect(await screen.findByText('Approved, not released yet')).toBeInTheDocument();
  });

  it('brings the older ones on request', async () => {
    requests = Array.from({ length: 101 }, (_, index) =>
      approved(index + 1, `Movie ${index + 1}`, { libraryStatus: 'available' }),
    );
    const user = openAs('admin', '/requests');
    expect(await screen.findByText('Movie 100')).toBeVisible();
    expect(screen.queryByText('Movie 101')).not.toBeInTheDocument();
    await user.click(await button('Show older requests'));
    expect(await screen.findByText('Movie 101')).toBeVisible();
    await noButton('Show older requests');
  });

  it('says when there are none, and when they cannot be loaded', async () => {
    const user = openAs('user', '/requests');
    expect(await screen.findByText(/^Nothing has been requested yet/)).toBeVisible();
    vi.mocked(api.requests).mockRejectedValue(refusal(400, 'invalid_request'));
    await user.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Home' }));
    (mountCache.mock.contexts as QueryClient[]).forEach((client) => client.clear());
    await user.click(screen.getByRole('button', { name: /^Account/ }));
    await user.click(screen.getByRole('link', { name: 'Requests' }));
    expect(await screen.findByText('Could not load the requests.', {}, { timeout: 3000 })).toBeVisible();
  });
});

describe('requests on Home', () => {
  it('shows what is approved or waits for that', async () => {
    requests = [
      request(1, 'Sunrise'), approved(3, 'Metropolis'),
      approved(5, 'Nosferatu', { libraryStatus: 'available' }),
    ];
    openAs('user', '/');
    const row = within(await screen.findByRole('region', { name: 'Requests on the way' }));
    expect(row.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/requests', '/movies/m3', '/discover/movie/1',
    ]);
    expect(row.getByText('Waiting for approval')).toBeVisible();
    expect(row.getByText('Approved, no file yet')).toBeVisible();
  });

  it('still shows an old one when many are ready since', async () => {
    pageMax = 2;
    requests = [
      ...[1, 2, 3].map((id) => approved(id, `Movie ${id}`, { libraryStatus: 'available' })),
      approved(9, 'Never found'),
    ];
    openAs('user', '/');
    const row = within(await screen.findByRole('region', { name: 'Requests on the way' }));
    expect(row.getByRole('link', { name: /^Never found/ })).toBeVisible();
  });
});
