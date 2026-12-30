import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MovieLibraryDetailDto, TvSeriesSeasonDto, TvSeriesSummaryDto } from '@mediarr/shared';
import App from '../App';
import { api, ApiError } from '../lib/api';
import {
  audioFixture,
  breakDown,
  fakePlayback,
  fakeTextTracks,
  loaded,
  NO_PROGRESS,
  playTo,
  sessionFixture,
  subtitlesFixture,
} from '../test/video';

/** The video player over a title's pop-up (#608). */

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: {
    me: vi.fn(),
    moduleVisibility: vi.fn(),
    movieLibrary: vi.fn(),
    movieLibraryDetail: vi.fn(),
    tvSeries: vi.fn(),
    tvSeriesSummary: vi.fn(),
    tvSeriesSeason: vi.fn(),
    wantedGets: vi.fn(),
    startPlayback: vi.fn(),
    keepPlaybackAlive: vi.fn(),
    endPlayback: vi.fn(),
    titleProgress: vi.fn(),
    seriesProgress: vi.fn(),
    reportProgress: vi.fn(),
    nextEpisode: vi.fn(),
    subtitleCues: vi.fn(),
    savePlaybackPreferences: vi.fn(),
  },
}));

const MOVIE = {
  id: 'dune', title: 'Dune', tmdbId: null, year: 2000, overview: null, posterUrl: null, backdropUrl: null,
  backdropUrlLarge: null, monitored: true, released: true, filePath: 'Dune.mp4', mediaItemId: null, quality: null,
  qualityProfileName: null, path: null, collectionId: null, collectionName: null, collectionMonitored: null,
} as MovieLibraryDetailDto;

const SERIES = {
  id: 'show', title: 'Show', tmdbId: null, overview: null, posterUrl: null, backdropUrl: null, backdropUrlLarge: null,
  monitored: true, stats: { withFile: 2, total: 3 }, bestQuality: null, status: null, network: null, firstAiredAt: null,
  path: null, qualityProfileName: null, seasons: [{ seasonNumber: 1, episodes: 3, missing: 0 }], newestSeason: 1,
} as unknown as TvSeriesSummaryDto;

const episode = (number: number, state: 'inLibrary' | 'notAired') => ({
  episodeId: `e${number}`, seasonNumber: 1, episodeNumber: String(number), title: `Case ${number}`,
  airDate: null, stillUrl: null, hasFile: state === 'inLibrary', quality: null, state,
  canPlay: state === 'inLibrary',
});
const SEASON: TvSeriesSeasonDto = {
  seasonNumber: 1,
  episodes: [episode(1, 'inLibrary'), episode(2, 'inLibrary'), episode(3, 'notAired')],
};

function openAt(address: string) {
  window.history.pushState(null, '', '/settings');
  window.history.pushState(null, '', address);
  render(<App />);
  return userEvent.setup();
}

const address = () => window.location.pathname;
const video = () => document.querySelector('video')!;

/** Until it plays. */
async function start() {
  await waitFor(() => expect(video().getAttribute('src')).toBeTruthy());
  act(() => loaded(video(), 600));
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  fakePlayback();
  vi.mocked(api.me).mockResolvedValue({
    user: { id: 'u1', username: 'sam', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
  });
  vi.mocked(api.moduleVisibility).mockResolvedValue({ hidden: [] });
  vi.mocked(api.movieLibrary).mockResolvedValue({ movies: [MOVIE as never], total: 1 });
  vi.mocked(api.movieLibraryDetail).mockResolvedValue(MOVIE);
  vi.mocked(api.tvSeries).mockResolvedValue({ series: [], total: 0 });
  vi.mocked(api.tvSeriesSummary).mockResolvedValue(SERIES);
  vi.mocked(api.tvSeriesSeason).mockResolvedValue(SEASON);
  vi.mocked(api.startPlayback).mockResolvedValue(sessionFixture('s1'));
  vi.mocked(api.endPlayback).mockResolvedValue(undefined);
  vi.mocked(api.titleProgress).mockResolvedValue(NO_PROGRESS);
  vi.mocked(api.seriesProgress).mockResolvedValue({ notInterested: false, hasFile: true, played: false, current: null, play: null, episodes: [] });
  vi.mocked(api.nextEpisode).mockResolvedValue({ episode: null, skipped: 0 });
  vi.mocked(api.reportProgress).mockResolvedValue({ applied: true, state: NO_PROGRESS });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Play in the pop-up of a movie', () => {
  it('opens the player over it, and Escape leads back to Resume', async () => {
    const user = openAt('/movies/dune');
    await user.click(await screen.findByRole('link', { name: 'Play Dune' }));
    expect(address()).toBe('/watch/movie/dune');
    await start();
    expect(document.title).toBe('Dune · Mediarr');
    act(() => playTo(video(), 240));

    vi.mocked(api.titleProgress).mockResolvedValue({
      ...NO_PROGRESS,
      positionMs: 240_000,
      durationMs: 600_000,
    });
    // Both at once: a second one after the player is gone closes the pop-up too.
    const goBack = vi.spyOn(window.history, 'go');
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    });
    expect(goBack).toHaveBeenCalledOnce();
    const resume = await screen.findByRole('link', { name: 'Resume Dune' });
    expect(address()).toBe('/movies/dune');
    expect(document.querySelector('video')).toBeNull();
    expect(resume).toHaveFocus();
    expect(screen.getByText('6 min left · In your library · Needs identify')).toBeInTheDocument();
  });

  it.each(['Back', 'Forward and Back'])('lets the pop-up close after %s', async (way) => {
    const user = openAt('/movies/dune');
    await user.click(await screen.findByRole('link', { name: 'Play Dune' }));
    const leavePlayer = async () => {
      await start();
      await user.click(screen.getByRole('button', { name: 'Back' }));
      await waitFor(() => expect(document.querySelector('video')).toBeNull());
      expect(address()).toBe('/movies/dune');
    };
    await leavePlayer();
    if (way !== 'Back') {
      act(() => window.history.forward());
      await waitFor(() => expect(address()).toBe('/watch/movie/dune'));
      await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
      await leavePlayer();
    }
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(address()).toBe('/movies'));
  });

  it('is not there without a file', async () => {
    vi.mocked(api.movieLibraryDetail).mockResolvedValue({ ...MOVIE, filePath: null });
    openAt('/movies/dune');
    await screen.findAllByText(/^No file/);
    expect(screen.queryByRole('link', { name: /Play|Resume/ })).toBeNull();
  });
});

describe('Play in the pop-up of a series', () => {
  it('starts the current episode, or any that has a file', async () => {
    const { episodeId: id, ...rest } = SEASON.episodes[1]!;
    vi.mocked(api.seriesProgress).mockResolvedValue({
      notInterested: false, hasFile: true,
      current: { id, ...rest },
      play: { id, ...rest },
      played: false,
      episodes: [{ ...NO_PROGRESS, episodeId: id, positionMs: 60_000, durationMs: 600_000 }],
    });
    const user = openAt('/tv/series/show');
    expect(await screen.findByText(/^S1 E2, 9 min left · /)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Resume Case 2' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Play Case 3' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Resume Show' })).toHaveAttribute('href', '/watch/series/show/1/e2');

    await user.click(screen.getByRole('link', { name: 'Play Case 1' }));
    const player = await screen.findByRole('dialog', { name: 'Show, S1 E1, Case 1' });
    expect(player).toBeInTheDocument();
    expect(api.titleProgress).toHaveBeenCalledWith('episode', 'e1');
  });
});

describe('an address opened directly', () => {
  it('has the title below it', async () => {
    const user = openAt('/watch/movie/dune');
    await start();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('link', { name: 'Play Dune' })).toBeInTheDocument();
    expect(address()).toBe('/movies/dune');
  });
});

describe('the controls', () => {
  it('answer to the keys', async () => {
    const user = openAt('/watch/movie/dune');
    await start();
    await user.keyboard(' ');
    expect(video().paused).toBe(true);
    await user.keyboard(' ');
    expect(video().paused).toBe(false);
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowLeft}');
    expect(video().currentTime).toBe(10);
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(video().volume).toBeCloseTo(0.9);

    // On a button, space presses that button and nothing else.
    screen.getByRole('button', { name: 'Mute' }).focus();
    await user.keyboard(' ');
    expect(video().muted).toBe(true);
    expect(video().paused).toBe(false);
  });

  it('stay muted when the volume goes down', async () => {
    const user = openAt('/watch/movie/dune');
    await start();
    await user.click(screen.getByRole('button', { name: 'Mute' }));
    await user.keyboard('{ArrowDown}');
    expect(video().muted).toBe(true);
    await user.keyboard('{ArrowUp}');
    expect(video().muted).toBe(false);
  });

  it('stay while a finger uses them, and hide afterwards', async () => {
    openAt('/watch/movie/dune');
    await start();
    vi.useFakeTimers();
    try {
      const bar = screen.getByRole('slider', { name: 'Position' });
      const isShown = () => bar.closest('.opacity-0') === null;
      const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
      const touch = { pointerType: 'touch' };
      fireEvent.pointerDown(video(), touch);
      fireEvent.click(video());
      fireEvent.click(video());
      expect(isShown()).toBe(true);
      const forward = screen.getByRole('button', { name: 'Forward 10 seconds' });
      for (let i = 0; i < 3; i++) {
        pass(2_000);
        fireEvent.pointerDown(forward, touch);
      }
      expect(isShown()).toBe(true);
      pass(2_000);
      fireEvent.pointerMove(bar, touch);
      pass(2_000);
      fireEvent.change(bar, { target: { value: '300' } });
      pass(2_000);
      expect(isShown()).toBe(true);
      pass(1_000);
      expect(isShown()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('seek with the bar, which says where it is', async () => {
    openAt('/watch/movie/dune');
    await start();
    const bar = screen.getByRole('slider', { name: 'Position' });
    fireEvent.change(bar, { target: { value: '300' } });
    expect(bar).toHaveAttribute('aria-valuetext', '5:00 of 10:00');
    await waitFor(() => expect(video().currentTime).toBe(300));
  });

  it('have no quality button when there is only one', async () => {
    openAt('/watch/movie/dune');
    await start();
    expect(screen.queryByRole('button', { name: 'Quality' })).toBeNull();
  });

  it('change the speed, and Escape closes that menu first', async () => {
    const user = openAt('/watch/movie/dune');
    await start();
    await user.click(screen.getByRole('button', { name: 'Speed' }));
    await user.click(screen.getByRole('radio', { name: '1.5×' }));
    expect(video().playbackRate).toBe(1.5);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(address()).toBe('/watch/movie/dune');
    expect(screen.getByRole('button', { name: 'Speed' })).toHaveFocus();
  });

  it('offer the qualities that the server has', async () => {
    const quality = { options: [null, 720, 480], current: null };
    vi.mocked(api.startPlayback).mockImplementation(async ({ maxHeight }) => ({
      ...sessionFixture('s1'),
      quality: { ...quality, current: maxHeight ?? null },
    }));
    const user = openAt('/watch/movie/dune');
    await start();
    await user.click(screen.getByRole('button', { name: 'Quality' }));
    expect(screen.getByRole('radio', { name: 'Original' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: '720p' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: '720p' })).toBeChecked());
    expect(vi.mocked(api.startPlayback).mock.lastCall?.[0].maxHeight).toBe(720);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByRole('button', { name: 'Quality' })).toHaveFocus();
    expect(address()).toBe('/watch/movie/dune');
  });

  it('remember the volume on this device', async () => {
    openAt('/watch/movie/dune');
    await start();
    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '40' } });
    cleanup();
    openAt('/watch/movie/dune');
    await start();
    expect(video().volume).toBe(0.4);
  });
});

describe('a video that cannot be played', () => {
  it('leaves the seek bar, to go on after a damaged spot', async () => {
    openAt('/watch/movie/dune');
    await start();
    act(() => playTo(video(), 60));
    act(() => breakDown(video(), 3));
    await waitFor(() => expect(api.startPlayback).toHaveBeenCalledTimes(2));
    await start();
    act(() => breakDown(video(), 3));
    expect(await screen.findByRole('alert')).toHaveTextContent(/stopped playing/);
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    fireEvent.change(screen.getByRole('slider', { name: 'Position' }), { target: { value: '90' } });
    await waitFor(() => expect(api.startPlayback).toHaveBeenCalledTimes(3));
    await start();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(video().currentTime).toBe(90);
  });

  it.each([
    ['format_not_supported', 409, /cannot play or convert the format/, false],
    ['no_file', 404, /has not found a file/, false],
    ['file_gone', 404, /no longer in your media folders/, true],
    ['file_unreachable', 503, /cannot be reached right now/, true],
    ['folder_unresponsive', 503, /media folder is not answering/, true],
  ])('says so: %s', async (error, status, text, hasRetry) => {
    vi.mocked(api.startPlayback).mockRejectedValue(new ApiError(status, { error }));
    openAt('/watch/movie/dune');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.queryAllByRole('button', { name: 'Try again' })).toHaveLength(hasRetry ? 1 : 0);
  });
});

describe('the episodes of a series (#612)', () => {
  /** Episode after episode, up to the last one. */
  function haveEpisodes(last: number) {
    vi.mocked(api.nextEpisode).mockImplementation(async (id) => {
      const number = Number(id.slice(1)) + 1;
      if (number > last) return { episode: null, skipped: 0 };
      const { episodeNumber, title, seasonNumber, stillUrl } = episode(number, 'inLibrary');
      return { episode: { id: `e${number}`, episodeNumber, title, seasonNumber, stillUrl }, skipped: 0 };
    });
  }
  /** Until this episode plays; the video stays the same one. */
  async function startEpisode(id: string) {
    await waitFor(() => expect(address()).toBe(`/watch/series/show/1/${id}`));
    await waitFor(() => expect(api.startPlayback).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: { type: 'episode', id } }),
    ));
    await start();
  }
  function end() {
    act(() => {
      playTo(video(), 600);
      video().pause();
      video().dispatchEvent(new Event('ended'));
    });
  }
  const card = () => screen.queryByRole('region', { name: 'Next episode' });

  it('offers the next one near the end, and starts it afterwards', async () => {
    haveEpisodes(2);
    const user = openAt('/tv/series/show');
    await user.click(await screen.findByRole('link', { name: 'Play Case 1' }));
    await startEpisode('e1');
    const same = video();
    await user.click(screen.getByRole('button', { name: 'Speed' }));
    await user.click(screen.getByRole('radio', { name: '1.5×' }));
    await user.keyboard('{Escape}');
    act(() => playTo(video(), 569));
    expect(card()).toBeNull();
    act(() => playTo(video(), 571));
    expect(card()).toHaveTextContent('S1 E2, Case 2');
    end();
    await startEpisode('e2');
    expect(video()).toBe(same);
    expect(video().playbackRate).toBe(1.5);
    expect(await screen.findByRole('dialog', { name: 'Show, S1 E2, Case 2' })).toBeInTheDocument();
    expect(api.reportProgress).toHaveBeenCalledWith(
      expect.objectContaining({ title: { type: 'episode', id: 'e1' }, positionMs: 600_000 }),
    );

    // The last one just ends.
    act(() => playTo(video(), 590));
    expect(card()).toBeNull();
    end();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next episode' })).toBeNull();
    expect(address()).toBe('/watch/series/show/1/e2');
    // Back leads out, and not to the episode before.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(address()).toBe('/tv/series/show'));
  });

  it('can be told not to go on, and says what is missing', async () => {
    const { episodeId: id, ...rest } = episode(3, 'inLibrary');
    vi.mocked(api.nextEpisode).mockResolvedValue({ episode: { id, ...rest }, skipped: 1 });
    const user = openAt('/watch/series/show/1/e1');
    await startEpisode('e1');
    act(() => playTo(video(), 580));
    expect(card()).toHaveTextContent('1 missing episode is skipped.');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(card()).toBeNull();
    end();
    await act(async () => {});
    expect(address()).toBe('/watch/series/show/1/e1');
    await user.click(screen.getByRole('button', { name: 'Next episode' }));
    await startEpisode('e3');
  });

  it('asks whether someone is there after three episodes without any input', async () => {
    haveEpisodes(9);
    openAt('/watch/series/show/1/e1');
    await startEpisode('e1');
    end();
    await startEpisode('e2');
    // Counts from here again.
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    end();
    for (const id of ['e3', 'e4', 'e5']) {
      await startEpisode(id);
      expect(screen.queryByText('Are you still watching?')).toBeNull();
      end();
    }
    expect(await screen.findByText('Are you still watching?')).toBeInTheDocument();
    expect(address()).toBe('/watch/series/show/1/e5');
    const goOn = screen.getByRole('button', { name: 'Keep watching' });
    expect(goOn).toHaveFocus();
    fireEvent.click(goOn);
    await startEpisode('e6');
    end();
    await startEpisode('e7');
  });

  it('lists them, and waits with the next one while the list is open', async () => {
    haveEpisodes(2);
    const user = openAt('/watch/series/show/1/e1');
    await startEpisode('e1');
    await user.click(screen.getByRole('button', { name: 'Episodes' }));
    const list = screen.getByRole('region', { name: 'Episodes' });
    expect(within(list).getByRole('button', { current: true })).toHaveFocus();
    expect(within(list).getByRole('button', { current: true })).toHaveTextContent('Case 1Playing now');
    // Not there yet, so there is nothing to click.
    expect(within(list).getByText('Case 3')).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /Case 3/ })).toBeNull();
    const { volume } = video();
    await user.keyboard('{ArrowDown}');
    expect(video().volume).toBe(volume);

    end();
    await act(async () => {});
    expect(address()).toBe('/watch/series/show/1/e1');
    await user.click(within(list).getByRole('button', { name: /Case 2/ }));
    await startEpisode('e2');
    expect(screen.queryByRole('region', { name: 'Episodes' })).toBeNull();
  });

  it('starts the current one again when it is picked after its end', async () => {
    haveEpisodes(2);
    const user = openAt('/watch/series/show/1/e1');
    await startEpisode('e1');
    await user.click(screen.getByRole('button', { name: 'Episodes' }));
    end();
    await user.click(screen.getByRole('button', { current: true }));
    await act(async () => {});
    expect(address()).toBe('/watch/series/show/1/e1');
    expect(video().currentTime).toBe(0);
    expect(video().paused).toBe(false);
    end();
    await startEpisode('e2');
  });

  it('offers only what Mediarr can play itself', async () => {
    const onServerOnly = { ...episode(2, 'inLibrary'), canPlay: false };
    vi.mocked(api.tvSeriesSeason).mockResolvedValue({ ...SEASON, episodes: [SEASON.episodes[0]!, onServerOnly] });
    const user = openAt('/watch/series/show/1/e1');
    await startEpisode('e1');
    await user.click(screen.getByRole('button', { name: 'Episodes' }));
    const list = within(screen.getByRole('region', { name: 'Episodes' }));
    expect(list.getByText("Not in Mediarr's media folders")).toBeInTheDocument();
    expect(list.queryByRole('button', { name: /Case 2/ })).toBeNull();
  });

  it('does not go on while the user moves the handle, nor take its place along', async () => {
    haveEpisodes(2);
    openAt('/watch/series/show/1/e1');
    await startEpisode('e1');
    const drag = (seconds: number) =>
      fireEvent.change(screen.getByRole('slider', { name: 'Position' }), { target: { value: String(seconds) } });
    drag(400);
    end();
    await act(async () => {});
    expect(address()).toBe('/watch/series/show/1/e1');
    await waitFor(() => expect(video().currentTime).toBe(400));

    // Next is pressed before the handle rests.
    drag(300);
    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }));
    await startEpisode('e2');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(video().currentTime).toBe(0);
    end();
    expect(api.startPlayback).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: { type: 'episode', id: 'e2' }, positionMs: 0 }),
    );
  });

  it('asks again what comes next when the server did not answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(api.nextEpisode).mockRejectedValue(new TypeError('Failed to fetch'));
      // One that no other test asked about: the answers are kept.
      openAt('/watch/series/show/1/e20');
      await startEpisode('e20');
      // Once more after a second, and then no more by itself.
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(api.nextEpisode).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: 'Next episode' })).toHaveAttribute('aria-disabled', 'true');
      haveEpisodes(21);
      await act(() => vi.advanceTimersByTimeAsync(16_000));
      expect(screen.getByRole('button', { name: 'Next episode' })).toHaveAttribute('aria-disabled', 'false');
      end();
      await startEpisode('e21');
    } finally {
      vi.useRealTimers();
    }
  });

  it('has none of it for a movie', async () => {
    openAt('/watch/movie/dune');
    await start();
    expect(screen.queryByRole('button', { name: /^(Next episode|Episodes)$/ })).toBeNull();
    expect(api.nextEpisode).not.toHaveBeenCalled();
  });
});

describe('subtitles and audio', () => {
  beforeEach(() => {
    fakeTextTracks();
    vi.mocked(api.savePlaybackPreferences).mockResolvedValue(undefined);
    vi.mocked(api.subtitleCues).mockResolvedValue({
      cues: [{ startMs: 0, endMs: 600_000, text: '<img src=x onerror=alert(1)>\nLine two' }],
      untilMs: null,
    });
    vi.mocked(api.startPlayback).mockImplementation(async ({ audio = 1, subtitles = null }) => ({
      ...sessionFixture('s1'),
      audio: [audioFixture(1, 'en'), audioFixture(2, null)],
      subtitles: [subtitlesFixture('3', 'en'), subtitlesFixture('4', 'de', { isPicture: true })],
      selection: { audio, subtitles, forcedSubtitles: null },
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('picks both in one menu, and shifts the text', async () => {
    const user = openAt('/watch/movie/dune');
    await start();
    const button = screen.getByRole('button', { name: 'Subtitles and audio' });
    await user.click(button);
    const menu = screen.getByRole('group', { name: 'Subtitles and audio' });
    expect(within(menu).getByRole('radio', { name: 'Off' })).toHaveFocus();
    expect(within(menu).queryByText('Timing')).toBeNull();

    await user.click(within(menu).getByRole('radio', { name: 'English' }));
    const text = await screen.findByText(/Line two/);
    // As it was written, and not as markup.
    expect(text.textContent).toBe('<img src=x onerror=alert(1)>\nLine two');
    expect(text.parentElement).toHaveAttribute('lang', 'en');
    await user.click(within(menu).getByRole('button', { name: 'Show subtitles 0.5 s later' }));
    expect(within(menu).getByText('0.5 s later')).toBeInTheDocument();

    await user.click(within(menu).getByRole('radio', { name: 'Unknown language, stereo' }));
    await waitFor(() =>
      expect(api.startPlayback).toHaveBeenLastCalledWith(expect.objectContaining({ audio: 2, subtitles: '3' })),
    );
    // Part of the picture, so there is nothing to shift.
    await user.click(within(menu).getByRole('radio', { name: 'German' }));
    await waitFor(() => expect(within(menu).queryByText('Timing')).toBeNull());
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(button).toHaveFocus();
  });

  it('has no button when there is nothing to choose', async () => {
    vi.mocked(api.startPlayback).mockResolvedValue({ ...sessionFixture('s1'), audio: [audioFixture(1, 'en')] });
    openAt('/watch/movie/dune');
    await start();
    expect(screen.queryByRole('button', { name: 'Subtitles and audio' })).toBeNull();
  });
});
