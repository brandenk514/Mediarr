import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HomeContinueDto,
  HomeResponseDto,
  MediaRequestDto,
  MovieLibraryDetailDto,
  ProgressLookupTitleDto,
  WantedGetDto,
} from '@mediarr/shared';
import { Dialog } from '../components/Dialog';
import { LibraryTile } from '../components/LibraryTile';
import { ReleaseRows } from '../components/ReleaseRows';
import { TitleMarks } from '../components/TitleMarks';
import { ToastOutlet, ToastProvider } from '../components/Toast';
import { api, ApiError } from '../lib/api';
import { AuthProvider } from '../lib/auth';
import { releasesByDay } from '../lib/calendar';
import { useTitleProgress } from '../lib/progress';
import { useRequestsOnTheWay } from '../lib/requests';
import { useFollowGets } from '../lib/wanted-gets';
import { calendarItem } from '../test/calendar-item';
import Home from './Home';
import MovieDetail from './MovieDetail';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      me: vi.fn(),
      home: vi.fn(),
      wantedGets: vi.fn(),
      movieLibraryDetail: vi.fn(),
      titleProgress: vi.fn(),
      progressLookup: vi.fn(),
      setPlayed: vi.fn(),
      setNotInterested: vi.fn(),
      undoMark: vi.fn(),
      requests: vi.fn(),
    },
  };
});

const NEW = { positionMs: null, durationMs: null, place: null, progress: null, played: false };
type Item = HomeContinueDto['items'][number];

function item(kind: Item['title']['kind'], title: string, more: Partial<Item> = {}): Item {
  const tile = { kind, id: title, tmdbId: null, title, year: null, creator: null, artworkUrl: null, posterUrl: null };
  return { ...NEW, title: tile, episode: null, canPlay: true, ...more };
}
const episode = (episodeNumber: string) => ({
  ...{ id: `e${episodeNumber}`, seasonNumber: 1, episodeNumber, title: null, stillUrl: null },
});
const HALF = { positionMs: 48 * 60_000, durationMs: 60 * 60_000, progress: 0.8 };

const SHERLOCK = item('series', 'Sherlock Holmes', { ...HALF, episode: episode('4') });
const FILM = item('movie', 'Nosferatu', { ...HALF, positionMs: 0, durationMs: 65 * 60_000 });

function homeWith(items: Item[], more: Partial<HomeResponseDto> = {}): HomeResponseDto {
  return {
    featured: null,
    continue: { failed: false, items },
    rows: [{ id: 'recent-movies', failed: false, items: [{ ...FILM.title, kind: 'movie' }] }],
    needsMediaFolder: false,
    ...more,
  };
}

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

const row = async () =>
  within(await screen.findByRole('region', { name: 'Pick up where you left off' }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.progressLookup).mockResolvedValue({ titles: [] });
  vi.mocked(api.wantedGets).mockResolvedValue({ items: [] });
  vi.mocked(api.setPlayed).mockResolvedValue({ undoId: 'undo-1' });
  vi.mocked(api.setNotInterested).mockResolvedValue({ undoId: 'undo-2' });
  vi.mocked(api.undoMark).mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('Pick up where you left off (#614)', () => {
  it('is the first row, and says how much is left', async () => {
    const next = item('series', 'Space Patrol', { episode: episode('5') });
    const book = item('book', 'Dracula', { place: 'x', progress: 0.35 });
    vi.mocked(api.home).mockResolvedValue(homeWith([SHERLOCK, FILM, next, book]));
    show(<Home />);
    const tiles = await row();
    expect(screen.getAllByRole('heading', { level: 2 })[0]).toHaveTextContent('Pick up where you left off');
    expect(tiles.getByText('S1 E4, 12 min left')).toBeVisible();
    expect(tiles.getByText('1 h 5 min left')).toBeVisible();
    expect(tiles.getByText('Next up, S1 E5')).toBeVisible();
    expect(tiles.getByRole('link', { name: 'Dracula Book 35% read' })).toBeInTheDocument();
    expect(tiles.getByRole('link', { name: 'Resume Sherlock Holmes, S1 E4' })).toHaveAttribute(
      'href',
      '/watch/series/Sherlock Holmes/1/e4',
    );
    expect(tiles.getByRole('link', { name: 'Play Space Patrol, S1 E5' })).toBeInTheDocument();
    // There is no reader yet (#440).
    expect(tiles.queryByRole('link', { name: /(Resume|Play|Read) Dracula/ })).toBeNull();
    expect(tiles.getByRole('button', { name: 'Mark Dracula as read' })).toBeInTheDocument();
  });

  it('is not there without anything started', async () => {
    vi.mocked(api.home).mockResolvedValue(homeWith([]));
    show(<Home />);
    await screen.findByRole('region', { name: 'Recently added movies' });
    expect(screen.queryByText('Pick up where you left off')).toBeNull();
  });

  it('features what the user is in the middle of', async () => {
    const featured = {
      ...{ kind: 'series' as const, id: 's', tmdbId: null, title: 'Sherlock Holmes', overview: null, year: 1954 },
      ...{ seasons: 1, resolution: null, artworkUrl: '/wide.jpg' },
      play: { ...NEW, ...HALF, episode: episode('4') },
    };
    vi.mocked(api.home).mockResolvedValue(homeWith([SHERLOCK], { featured }));
    show(<Home />);
    expect(await screen.findByText('1954 series · 1 season · S1 E4 · 12 min left')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Resume Sherlock Holmes' })).toHaveAttribute(
      'href',
      '/watch/series/s/1/e4',
    );
  });

  it('marks only the current episode, and shows the next one', async () => {
    vi.mocked(api.home)
      .mockResolvedValueOnce(homeWith([SHERLOCK]))
      .mockResolvedValue(homeWith([item('series', 'Sherlock Holmes', { episode: episode('5') })]));
    const user = show(<Home />);
    await user.click((await row()).getByRole('button', { name: 'Mark Sherlock Holmes, S1 E4 as played' }));
    expect(api.setPlayed).toHaveBeenCalledWith({ title: { type: 'episode', id: 'e4' }, played: true });
    expect(await screen.findByRole('status')).toHaveTextContent('Sherlock Holmes, S1 E4 marked as played.');
    expect(await screen.findByText('Next up, S1 E5')).toBeVisible();
  });

  it('gives the focus to the next episode when the message is dismissed', async () => {
    vi.mocked(api.home)
      .mockResolvedValueOnce(homeWith([SHERLOCK]))
      .mockResolvedValue(homeWith([item('series', 'Sherlock Holmes', { episode: episode('5') })]));
    const user = show(<Home />);
    const button = (await row()).getByRole('button', { name: /^Mark Sherlock Holmes, S1 E4/ });
    act(() => button.focus());
    await user.keyboard('{Enter}');
    await screen.findByText('Next up, S1 E5');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('button', { name: 'Mark Sherlock Holmes, S1 E5 as played' })).toHaveFocus();
  });

  it('has no Play for what has no file to play', async () => {
    vi.mocked(api.home).mockResolvedValue(homeWith([{ ...FILM, canPlay: false }]));
    show(<Home />);
    const tiles = await row();
    expect(tiles.getByRole('button', { name: 'Mark Nosferatu as played' })).toBeInTheDocument();
    expect(tiles.queryByRole('link', { name: /^(Play|Resume)/ })).toBeNull();
  });

  it('takes a title off by keyboard, and brings it and the focus back with Undo', async () => {
    vi.mocked(api.home)
      .mockResolvedValueOnce(homeWith([SHERLOCK, FILM]))
      .mockResolvedValueOnce(homeWith([SHERLOCK]))
      .mockResolvedValue(homeWith([SHERLOCK, FILM]));
    const user = show(<Home />);
    const button = (await row()).getByRole('button', { name: 'Not interested in Nosferatu' });
    act(() => button.focus());
    await user.keyboard('{Enter}');
    expect(api.setNotInterested).toHaveBeenCalledWith({
      ...{ title: { type: 'movie', id: 'Nosferatu' }, notInterested: true },
    });
    const undo = await screen.findByRole('button', { name: /^Undo: Nosferatu won’t show up/ });
    expect(undo).toHaveFocus();
    await waitFor(() => expect(button).not.toBeInTheDocument());

    await user.keyboard('{Enter}');
    expect(api.undoMark).toHaveBeenCalledWith('undo-2');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Not interested in Nosferatu' })).toHaveFocus(),
    );
    expect(screen.getByRole('status')).toHaveTextContent('Undone.');
  });

  it('gives the focus to the page when the tile is gone for good', async () => {
    vi.mocked(api.home).mockResolvedValueOnce(homeWith([FILM])).mockResolvedValue(homeWith([]));
    const user = show(<Home />);
    act(() => screen.queryByRole('main')?.blur());
    const button = (await row()).getByRole('button', { name: 'Not interested in Nosferatu' });
    act(() => button.focus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(button).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('main')).toHaveFocus();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('says when it could not be saved or taken back', async () => {
    vi.mocked(api.home).mockResolvedValue(homeWith([FILM]));
    vi.mocked(api.setPlayed).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(api.undoMark).mockRejectedValue(new Error('too late'));
    const user = show(<Home />);
    const button = (await row()).getByRole('button', { name: 'Mark Nosferatu as played' });
    await user.click(button);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Could not save this.'));
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
    await user.click(button);
    await user.click(await screen.findByRole('button', { name: /^Undo/ }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Could not undo this.'));
  });

  it('can try Undo again, unless it is too late', async () => {
    vi.mocked(api.home).mockResolvedValue(homeWith([FILM]));
    vi.mocked(api.undoMark)
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new ApiError(404, { error: 'undo_expired' }));
    const user = show(<Home />);
    await user.click((await row()).getByRole('button', { name: 'Mark Nosferatu as played' }));
    await user.click(await screen.findByRole('button', { name: /^Undo: Nosferatu/ }));
    await user.click(await screen.findByRole('button', { name: 'Undo: Could not undo this.' }));
    expect(api.undoMark).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('Could not undo this.');
  });

  it('keeps a newer message when an earlier Undo is done', async () => {
    vi.mocked(api.home).mockResolvedValue(homeWith([FILM]));
    let finish = () => {};
    vi.mocked(api.undoMark).mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const user = show(<Home />);
    const tiles = await row();
    await user.click(tiles.getByRole('button', { name: 'Mark Nosferatu as played' }));
    await user.click(await screen.findByRole('button', { name: /^Undo/ }));
    await user.click(tiles.getByRole('button', { name: 'Not interested in Nosferatu' }));
    const newer = await screen.findByRole('button', { name: /^Undo: Nosferatu won’t show up/ });
    const loaded = vi.mocked(api.home).mock.calls.length;
    await act(async () => finish());
    await waitFor(() => expect(vi.mocked(api.home).mock.calls.length).toBeGreaterThan(loaded));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(newer).toBeInTheDocument();
  });
});

describe('the message', () => {
  const MARKS = { hasFile: true, played: false, isStarted: false, notInterested: false };
  const marks = <TitleMarks title={{ type: 'movie', id: 'm' }} name="Nosferatu" state={MARKS} />;

  it('goes away by itself, but not from under the pointer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(marks);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('button', { name: 'Mark as played' }));
    const undo = await screen.findByRole('button', { name: /^Undo/ });
    await user.hover(undo);
    act(() => vi.advanceTimersByTime(30_000));
    expect(undo).toBeInTheDocument();
    await user.unhover(undo);
    act(() => vi.advanceTimersByTime(11_000));
    expect(undo).not.toBeInTheDocument();
  });

  it('appears inside an open dialog, where it can be used', async () => {
    const user = show(
      <Dialog title="Nosferatu" onClose={() => {}}>
        {marks}
      </Dialog>,
    );
    await user.click(screen.getByRole('button', { name: 'Not interested' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByRole('button', { name: /^Undo/ })).toBeInTheDocument();
    expect(dialog.getByRole('status')).toHaveTextContent('Your place is kept.');
  });

  it('gives the focus back inside the dialog, not to the same title behind it', async () => {
    const user = show(
      <>
        {marks}
        <Dialog title="Nosferatu" onClose={() => {}}>
          {marks}
        </Dialog>
      </>,
    );
    const button = within(screen.getByRole('dialog')).getByRole('button', { name: 'Not interested' });
    act(() => button.focus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: /^Undo/ })).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(button).toHaveFocus());
  });
});

describe('marks in the pop-up of a title', () => {
  function showMovie(progress: object) {
    vi.mocked(api.movieLibraryDetail).mockResolvedValue({
      ...{ id: 'm', title: 'Nosferatu', filePath: '/m.mkv', tmdbId: 1, monitored: true, quality: null },
    } as MovieLibraryDetailDto);
    vi.mocked(api.titleProgress).mockResolvedValue({
      ...{ ...NEW, notInterested: false, hasFile: true, ...progress },
    });
    return show(<MovieDetail onUnknown={() => {}} />, '/movies/m');
  }

  it('says that it is played, and takes it back', async () => {
    const user = showMovie({ played: true });
    expect(await screen.findByText('Played · In your library')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mark as unplayed' }));
    expect(api.setPlayed).toHaveBeenCalledWith(expect.objectContaining({ played: false }));
  });

  it('can finish by hand what is being watched again', async () => {
    showMovie({ played: true, ...HALF });
    expect(await screen.findByText('12 min left · In your library')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as played' })).toBeInTheDocument();
  });

  it('says that the place is kept, and lets the title come back', async () => {
    const user = showMovie({ notInterested: true, ...HALF });
    expect(
      await screen.findByText('Not interested, your place is kept · 12 min left · In your library'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Interested again' }));
    expect(api.setNotInterested).toHaveBeenCalledWith(expect.objectContaining({ notInterested: false }));
  });

  it('has none without a file', async () => {
    showMovie({ hasFile: false });
    await screen.findByText('In your library');
    expect(screen.queryByRole('button', { name: /Mark as|interested/ })).toBeNull();
  });
});

describe('progress on tiles', () => {
  const found = (type: ProgressLookupTitleDto['type'], id: string, more: object = {}) => ({
    ...{ ...NEW, type, id, canPlay: true, episode: null, ...more },
  });
  const tile = { shape: 'wide' as const, artwork: null, to: '/' };

  it('asks once for all tiles, and shows bars, check marks and Play', async () => {
    vi.mocked(api.progressLookup).mockResolvedValue({
      titles: [found('movie', 'a', HALF), found('series', 'b', { played: true, episode: episode('1') })],
    });
    show(
      <>
        <LibraryTile {...tile} id="a" kind="movie" title="A" withPlay />
        <LibraryTile {...tile} id="b" kind="series" title="B" withPlay />
        <LibraryTile {...tile} id="c" kind="movie" title="C" withPlay />
        <LibraryTile {...tile} id="d" kind="artist" title="D" />
      </>,
    );
    expect(await screen.findByRole('link', { name: 'A Movie 80% watched' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'B Series Played' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Resume A' })).toHaveAttribute('href', '/watch/movie/a');
    expect(screen.getByRole('link', { name: 'Play B' })).toHaveAttribute('href', '/watch/series/b/1/e1');
    expect(screen.queryByRole('link', { name: 'Play C' })).toBeNull();
    expect(api.progressLookup).toHaveBeenCalledTimes(1);
    expect(api.progressLookup).toHaveBeenCalledWith(['movie:a', 'series:b', 'movie:c']);
  });

  it('has Play in the calendar for what is in the library', async () => {
    const own = calendarItem({ mediaType: 'movie', id: 'a', title: 'Here', date: '2026-12-29', status: 'in_library' });
    const other = calendarItem({ mediaType: 'movie', id: 'b', title: 'Later', date: '2026-12-29', status: 'not_out_yet' });
    vi.mocked(api.progressLookup).mockResolvedValue({ titles: [found('movie', 'a')] });
    show(<ReleaseRows releases={[...releasesByDay([own, other]).values()].flat()} />);
    expect(await screen.findByRole('link', { name: 'Play Here' })).toBeInTheDocument();
    expect(api.progressLookup).toHaveBeenCalledWith(['movie:a']);
  });
});

describe('when a download ends', () => {
  function Followed() {
    const queryClient = useQueryClient();
    useFollowGets('books');
    const progress = useTitleProgress('book', 'b');
    const requests = useRequestsOnTheWay();
    const setGets = (items: WantedGetDto[]) =>
      queryClient.setQueryData(['wanted-gets', 'books'], { items });
    return (
      <>
        <p>{progress.data?.hasFile ? 'has a file' : 'no file'}</p>
        <p>{requests.data?.length} on the way</p>
        <button onClick={() => setGets([])}>imported</button>
      </>
    );
  }

  it('asks again what the title can do now', async () => {
    vi.mocked(api.me).mockResolvedValue({
      user: { id: 'u1', username: 'sam', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' },
    });
    vi.mocked(api.wantedGets).mockResolvedValue({
      items: [{ id: 'b', state: 'grabbed', reason: null }],
    });
    vi.mocked(api.titleProgress)
      .mockResolvedValueOnce({ ...NEW, notInterested: false, hasFile: false })
      .mockResolvedValue({ ...NEW, notInterested: false, hasFile: true });
    vi.mocked(api.requests).mockResolvedValue({
      requests: [{ id: 'r' } as MediaRequestDto],
      total: 1,
    });
    const user = show(<Followed />);
    await screen.findByText('1 on the way');
    await screen.findByText('no file');
    await waitFor(() => expect(api.wantedGets).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    vi.mocked(api.requests).mockResolvedValue({ requests: [], total: 0 });
    await user.click(screen.getByRole('button', { name: 'imported' }));
    expect(await screen.findByText('has a file')).toBeInTheDocument();
    expect(await screen.findByText('0 on the way')).toBeInTheDocument();
  });
});
