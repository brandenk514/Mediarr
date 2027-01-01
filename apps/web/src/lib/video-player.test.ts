import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { api, ApiError } from './api';
import { takeOver } from './now-playing';
import { loadSegments, playableSegments } from './segment-stream';
import { UnplayableError } from './unplayable-error';
import { createVideoPlayer, type VideoPlayer, type VideoState } from './video-player';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  api: {
    startPlayback: vi.fn(),
    keepPlaybackAlive: vi.fn(),
    endPlayback: vi.fn(),
    titleProgress: vi.fn(),
    reportProgress: vi.fn(),
    checkStream: vi.fn(),
    subtitleCues: vi.fn(),
    savePlaybackPreferences: vi.fn(),
  },
}));
vi.mock('./segment-stream', () => ({ loadSegments: vi.fn(), playableSegments: vi.fn() }));

const TITLE = { type: 'movie', id: 'm1' } as const;
const NETWORK = 2;
const DECODE = 3;
const NOT_SUPPORTED = 4;
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

let video: HTMLVideoElement;
let player: VideoPlayer;
let state: VideoState;
let play: ReturnType<typeof fakePlayback>['play'];

const settle = () => vi.advanceTimersByTimeAsync(0);
const saved = () => vi.mocked(api.reportProgress).mock.calls.map(([body]) => 'positionMs' in body && body.positionMs);

async function open(positionMs: number | null = null) {
  vi.mocked(api.titleProgress).mockResolvedValue({ ...NO_PROGRESS, positionMs });
  player = createVideoPlayer(video, TITLE, (next) => (state = next));
  await settle();
}

async function openAndPlay(positionMs: number | null = null) {
  await open(positionMs);
  loaded(video, 600);
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  ({ play } = fakePlayback());
  let count = 0;
  vi.mocked(api.startPlayback).mockImplementation(async () => sessionFixture(`s${++count}`));
  vi.mocked(api.keepPlaybackAlive).mockResolvedValue(undefined);
  vi.mocked(api.endPlayback).mockResolvedValue(undefined);
  vi.mocked(api.reportProgress).mockResolvedValue({ applied: true, state: NO_PROGRESS });
  video = document.createElement('video');
  vi.mocked(playableSegments).mockReturnValue(null);
  localStorage.clear();
});

afterEach(async () => {
  await player.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('starting', () => {
  it('goes on where the user stopped', async () => {
    await openAndPlay(120_000);
    expect(video.currentTime).toBe(120);
    expect(video.getAttribute('src')).toBe('/api/v1/playback/sessions/s1/stream');
    expect(state).toMatchObject({ phase: 'ready', isPlaying: true, durationMs: 600_000 });
    expect(video.paused).toBe(false);
  });

  it('waits for Play when the browser does not let it start by itself', async () => {
    play.mockRejectedValueOnce(new DOMException('no click', 'NotAllowedError'));
    await openAndPlay();
    expect(state).toMatchObject({ phase: 'ready', isPlaying: false });
    player.toggle();
    expect(video.paused).toBe(false);
  });

  it('does not skip before it knows where the user stopped', async () => {
    let answer = (_: Awaited<ReturnType<typeof api.titleProgress>>) => {};
    vi.mocked(api.titleProgress).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    player = createVideoPlayer(video, TITLE, (next) => (state = next));
    player.skip(10_000);
    answer({ ...NO_PROGRESS, positionMs: 120_000 });
    await settle();
    player.skip(10_000);
    loaded(video, 600);
    expect(video.currentTime).toBe(130);
  });

  it('stays paused when the user paused while it loaded', async () => {
    await open();
    player.pause();
    loaded(video, 600);
    expect(play).not.toHaveBeenCalled();
  });

  it('says why the server cannot play it, and tries again when asked', async () => {
    const error = new ApiError(404, { error: 'file_gone' });
    vi.mocked(api.startPlayback).mockRejectedValueOnce(error);
    await open();
    expect(state).toMatchObject({ phase: 'failed', error });
    player.retry();
    await settle();
    loaded(video, 600);
    expect(state.phase).toBe('ready');
  });

  it('pauses what played before, and is paused by what starts next', async () => {
    const pauseMusic = vi.fn();
    takeOver(pauseMusic);
    await openAndPlay();
    expect(pauseMusic).toHaveBeenCalledOnce();
    takeOver(pauseMusic);
    expect(state.isPlaying).toBe(false);
    expect(video.paused).toBe(true);
  });
});

describe('saving the position', () => {
  it('saves regularly, on pause and on closing, and only what is new', async () => {
    await openAndPlay();
    playTo(video, 8);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saved()).toEqual([8_000]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saved()).toEqual([8_000]);
    playTo(video, 20);
    player.pause();
    expect(saved()).toEqual([8_000, 20_000]);
    player.seek(300_000);
    await player.close();
    expect(saved()).toEqual([8_000, 20_000, 300_000]);
  });

  it('never overwrites the position with the start when it closes early', async () => {
    let answer = (_: Awaited<ReturnType<typeof api.titleProgress>>) => {};
    vi.mocked(api.titleProgress).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    player = createVideoPlayer(video, TITLE, (next) => (state = next));
    await player.close();
    answer({ ...NO_PROGRESS, positionMs: 120_000 });
    await settle();
    expect(api.startPlayback).not.toHaveBeenCalled();
    expect(api.reportProgress).not.toHaveBeenCalled();

    await open(120_000);
    // The browser reports the start of the file before it jumps.
    playTo(video, 0);
    await player.close();
    expect(api.reportProgress).not.toHaveBeenCalled();
  });

  it('sends a position again that did not arrive', async () => {
    await openAndPlay();
    vi.mocked(api.reportProgress).mockImplementationOnce(offline);
    playTo(video, 30);
    player.pause();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saved()).toEqual([30_000, 30_000]);
  });

  it('is done closing only when a save from before has arrived', async () => {
    await openAndPlay();
    let arrive = () => {};
    vi.mocked(api.reportProgress).mockReturnValueOnce(
      new Promise((resolve) => (arrive = () => resolve({ applied: true, state: NO_PROGRESS }))),
    );
    playTo(video, 30);
    player.pause();
    const onClosed = vi.fn();
    void player.close().then(onClosed);
    await settle();
    expect(onClosed).not.toHaveBeenCalled();
    arrive();
    await settle();
    expect(onClosed).toHaveBeenCalledOnce();
    expect(saved()).toEqual([30_000]);
  });

  it('sends a position once more when it got lost while closing', async () => {
    await openAndPlay();
    vi.mocked(api.reportProgress).mockImplementationOnce(offline);
    playTo(video, 30);
    player.pause();
    await player.close();
    expect(saved()).toEqual([30_000, 30_000]);
  });

  it.each([true, false])(
    'starts again when the page was left while it loaded (session started: %s)',
    async (hasSession) => {
      let answer = (_: ReturnType<typeof sessionFixture>) => {};
      if (!hasSession) {
        vi.mocked(api.startPlayback).mockReturnValueOnce(
          new Promise((resolve) => (answer = resolve)),
        );
      }
      await open(120_000);
      // The one of a page that has just opened means nothing.
      window.dispatchEvent(new Event('pageshow'));
      await settle();
      expect(api.startPlayback).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
      answer(sessionFixture('late'));
      await settle();
      expect(api.startPlayback).toHaveBeenCalledTimes(2);
      // Nothing goes on for a page that was left.
      if (hasSession) expect(api.endPlayback).toHaveBeenCalledWith('s1');
      else expect(vi.mocked(api.startPlayback).mock.lastCall?.[0].replaces).toBe('late');
      loaded(video, 600);
      expect(state.phase).toBe('ready');
      expect(video.currentTime).toBe(120);
    },
  );

  it('saves when the page goes away, and starts again if it comes back', async () => {
    await openAndPlay();
    playTo(video, 45);
    window.dispatchEvent(new Event('pagehide'));
    expect(saved()).toEqual([45_000]);
    expect(api.endPlayback).toHaveBeenCalledWith('s1');
    window.dispatchEvent(new Event('pageshow'));
    await settle();
    loaded(video, 600);
    expect(video.currentTime).toBe(45);
    expect(state.isPlaying).toBe(false);
  });
});

describe('losing the connection', () => {
  it('keeps trying, and goes on from the same place', async () => {
    await openAndPlay();
    playTo(video, 200);
    vi.mocked(api.startPlayback).mockImplementationOnce(offline).mockImplementationOnce(offline);
    breakDown(video, NETWORK);
    await settle();
    expect(state).toMatchObject({ phase: 'reconnecting', positionMs: 200_000, isPlaying: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.phase).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(2_000);
    loaded(video, 600);
    expect(state.phase).toBe('ready');
    expect(video.currentTime).toBe(200);
    expect(video.paused).toBe(false);
  });

  it.each([
    ['a proxy without the server', new ApiError(502, null)],
    ['a server without Redis (#751)', new ApiError(503, { error: 'redis_unavailable' })],
  ])('takes an answer from %s for a lost connection', async (_name, error) => {
    vi.mocked(api.startPlayback).mockRejectedValueOnce(error);
    await open();
    expect(state.phase).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
    expect(state.phase).toBe('loading');
  });

  it('does not wait for the next try once the network is back', async () => {
    vi.mocked(api.startPlayback).mockImplementationOnce(offline);
    await open();
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
  });

  it('starts a new session when the old one has ended', async () => {
    await openAndPlay();
    playTo(video, 60);
    vi.mocked(api.keepPlaybackAlive).mockRejectedValueOnce(new ApiError(404, null));
    await vi.advanceTimersByTimeAsync(60_000);
    loaded(video, 600);
    expect(video.getAttribute('src')).toContain('/s2/');
    expect(video.currentTime).toBe(60);
  });

  it('finds out why a video waits for data', async () => {
    await openAndPlay();
    vi.mocked(api.keepPlaybackAlive).mockImplementation(offline);
    video.dispatchEvent(new Event('waiting'));
    expect(state.isWaiting).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.phase).toBe('reconnecting');
  });

  it.each([DECODE, NOT_SUPPORTED])('gives up on a video that breaks twice (code %i)', async (code) => {
    await openAndPlay();
    playTo(video, 60);
    breakDown(video, code);
    await settle();
    loaded(video, 600);
    breakDown(video, code);
    await settle();
    expect(state.phase).toBe('failed');
    expect(state.error).toBeInstanceOf(UnplayableError);
  });

  it('does not blame the file for a connection that breaks again and again', async () => {
    await openAndPlay();
    playTo(video, 60);
    vi.mocked(api.startPlayback).mockImplementationOnce(offline);
    breakDown(video, NETWORK);
    await vi.advanceTimersByTimeAsync(1_000);
    // Connected, but the first answer for the video is an error of the proxy.
    breakDown(video, NOT_SUPPORTED);
    await settle();
    loaded(video, 600);
    expect(state.phase).toBe('ready');

    // And again right away, with the server gone as well.
    vi.mocked(api.keepPlaybackAlive).mockRejectedValueOnce(new ApiError(502, null));
    breakDown(video, NOT_SUPPORTED);
    await settle();
    expect(state.phase).toBe('reconnecting');
  });

  it('starts a new stream when the old one hangs, but not when it is only slow', async () => {
    await openAndPlay();
    playTo(video, 60);
    video.dispatchEvent(new Event('waiting'));
    for (let i = 0; i < 5; i++) {
      video.dispatchEvent(new Event('progress'));
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(api.startPlayback).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
    loaded(video, 600);
    expect(video.currentTime).toBe(60);
  });

  it('also notices a stream that hangs before the video has loaded', async () => {
    await open();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
    loaded(video, 600);
    player.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
  });
});

describe('failing', () => {
  it('stops the video, which would go on behind the message', async () => {
    await openAndPlay();
    vi.mocked(api.keepPlaybackAlive).mockRejectedValueOnce(new ApiError(404, null));
    vi.mocked(api.startPlayback).mockRejectedValueOnce(
      new ApiError(503, { error: 'file_unreachable' }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.phase).toBe('failed');
    expect(video.paused).toBe(true);
    expect(video.hasAttribute('src')).toBe(false);
    player.retry();
    await settle();
    loaded(video, 600);
    expect(state).toMatchObject({ phase: 'ready', isPlaying: true });
  });

  it('gets past a damaged spot when the user picks another place', async () => {
    await openAndPlay();
    playTo(video, 60);
    breakDown(video, DECODE);
    await settle();
    loaded(video, 600);
    breakDown(video, DECODE);
    await settle();
    expect(state.phase).toBe('failed');
    player.seek(90_000);
    await settle();
    loaded(video, 600);
    expect(state.phase).toBe('ready');
    expect(video.currentTime).toBe(90);
  });
});

describe('closing', () => {
  it('leaves nothing behind', async () => {
    await openAndPlay();
    await player.close();
    expect(api.endPlayback).toHaveBeenCalledWith('s1');
    expect(video.paused).toBe(true);
    expect(video.hasAttribute('src')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends a session that starts too late', async () => {
    let answer = (_: ReturnType<typeof sessionFixture>) => {};
    vi.mocked(api.startPlayback).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open();
    await player.close();
    answer(sessionFixture('late'));
    await settle();
    expect(api.endPlayback).toHaveBeenCalledWith('late');
    expect(video.hasAttribute('src')).toBe(false);
  });
});

describe('a title that the server converts', () => {
  const SEGMENTS = { video: [{ codec: 'h264', maxBitDepth: 8 }], audio: ['aac'] };
  const detach = vi.fn();
  /** What the server was asked for last. */
  const asked = () => vi.mocked(api.startPlayback).mock.lastCall![0];
  const breakStream = () => vi.mocked(loadSegments).mock.lastCall![3]();

  /** Streams begin 4 seconds before the place that was asked for. */
  function convert(picture = true) {
    vi.mocked(playableSegments).mockReturnValue(SEGMENTS);
    vi.mocked(loadSegments).mockReturnValue(detach);
    let count = 0;
    vi.mocked(api.startPlayback).mockImplementation(async ({ positionMs, maxHeight }) => ({
      ...sessionFixture(`c${++count}`),
      conversion: { startMs: Math.max(0, (positionMs ?? 0) - 4_000), picture, sound: true },
      quality: { options: [1080, 720], current: maxHeight ?? 1080 },
    }));
  }
  function buffered(from: number, to: number) {
    const ranges = { length: 1, start: () => from, end: () => to };
    Object.defineProperty(video, 'buffered', { value: ranges, configurable: true });
  }

  it('counts from where the stream begins, and keeps the length of the title', async () => {
    convert();
    await open(120_000);
    expect(asked()).toMatchObject({ positionMs: 120_000, segments: SEGMENTS, maxHeight: null });
    expect(loadSegments).toHaveBeenCalledWith(video, sessionFixture('c1').streamUrl, 4, expect.any(Function));
    loaded(video, 12);
    expect(video.currentTime).toBe(4);
    playTo(video, 30);
    expect(state).toMatchObject({ positionMs: 146_000, durationMs: 600_000, isConverted: true });
  });

  it('moves within what has loaded, and asks for a new stream for other places', async () => {
    convert();
    await openAndPlay(120_000);
    buffered(0, 60);
    player.skip(10_000);
    expect(video.currentTime).toBe(14);
    expect(api.startPlayback).toHaveBeenCalledTimes(1);

    // Several steps are one move, and the time shows it at once.
    for (let step = 0; step < 10; step += 1) player.skip(10_000);
    expect(state).toMatchObject({ phase: 'loading', positionMs: 230_000, isPlaying: true });
    playTo(video, 15);
    expect(state.positionMs).toBe(230_000);
    await vi.advanceTimersByTimeAsync(300);
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
    expect(asked()).toMatchObject({ positionMs: 230_000, replaces: 'c1' });
    loaded(video, 12);
    expect(state.phase).toBe('ready');
    expect(video.currentTime).toBe(4);
    // Told with the request, not beside it.
    expect(api.endPlayback).not.toHaveBeenCalled();

    player.seek(1_000);
    await vi.advanceTimersByTimeAsync(300);
    expect(asked()).toMatchObject({ positionMs: 1_000, replaces: 'c2' });
  });

  it('starts over when the user went elsewhere before the stream was there', async () => {
    convert();
    vi.mocked(api.titleProgress).mockResolvedValue({ ...NO_PROGRESS, positionMs: 0 });
    const first = { ...(await api.startPlayback({ title: TITLE, formats: [] })), id: 'first' };
    let answer = (_: typeof first) => {};
    vi.mocked(api.startPlayback).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await open(0);
    player.seek(300_000);
    answer(first);
    await settle();
    expect(asked()).toMatchObject({ positionMs: 300_000, replaces: 'first' });
  });

  it('changes the quality from the same place, and remembers it on this device', async () => {
    convert();
    await openAndPlay(120_000);
    playTo(video, 30);
    player.setMaxHeight(720);
    expect(video.paused).toBe(true);
    await settle();
    expect(asked()).toMatchObject({ positionMs: 146_000, maxHeight: 720, replaces: 'c1' });
    expect(state).toMatchObject({ isPlaying: true, quality: { current: 720 } });
    await player.close();
    await open();
    expect(asked().maxHeight).toBe(720);
  });

  it('takes the best quality of one title for no limit, unless it has to be asked for', async () => {
    convert();
    await openAndPlay();
    player.setMaxHeight(720);
    await settle();
    // The server's own choice for this title, which is less than others have.
    player.setMaxHeight(1080);
    await settle();
    expect(asked().maxHeight).toBeNull();
    expect(localStorage).toHaveLength(0);

    vi.mocked(api.startPlayback).mockResolvedValue({
      ...sessionFixture('4k'),
      quality: { options: [2160, 1080], current: 1080 },
    });
    player.retry();
    await settle();
    player.setMaxHeight(2160);
    await settle();
    expect(asked().maxHeight).toBe(2160);
  });

  it('begins at the beginning of a stream, wherever the browser would', async () => {
    convert();
    await open(0);
    video.currentTime = 50;
    loaded(video, 60);
    expect(video.currentTime).toBe(0);
  });

  it('has everything converted when the browser cannot play what it said it can', async () => {
    vi.mocked(playableSegments).mockReturnValue(SEGMENTS);
    await openAndPlay();
    breakDown(video, DECODE);
    await settle();
    expect(asked().segments).toEqual(SEGMENTS);
    breakDown(video, DECODE);
    await settle();
    expect(asked()).toMatchObject({ formats: [], segments: { video: [], audio: [] } });
    breakDown(video, DECODE);
    await settle();
    expect(state.phase).toBe('failed');
    expect(state.error).toBeInstanceOf(UnplayableError);
  });

  it('says what the server knows about a stream that breaks', async () => {
    convert();
    await openAndPlay();
    breakStream();
    await settle();
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
    vi.mocked(api.checkStream).mockRejectedValue(new ApiError(507, { error: 'disk_full' }));
    breakStream();
    await settle();
    expect(state).toMatchObject({ phase: 'failed', error: { status: 507 } });
    expect(detach).toHaveBeenCalled();
    expect(api.endPlayback).toHaveBeenCalledWith('c2');
  });

  it('gives a slow server time', async () => {
    convert();
    await open();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(api.startPlayback).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
  });

  it('ends the conversion when it closes', async () => {
    convert();
    await openAndPlay();
    await player.close();
    expect(api.endPlayback).toHaveBeenCalledWith('c1');
    expect(detach).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the player after this one', () => {
  const next = () => {
    const first = player;
    void first.close();
    player = createVideoPlayer(video, { type: 'movie', id: 'm2' }, (now) => (state = now), {
      before: first.released(),
    });
  };

  it('asks for its title once the session before has ended', async () => {
    await openAndPlay();
    let ended = () => {};
    vi.mocked(api.endPlayback).mockReturnValueOnce(new Promise((resolve) => (ended = resolve)));
    next();
    await settle();
    expect(api.endPlayback).toHaveBeenCalledWith('s1');
    expect(api.startPlayback).toHaveBeenCalledTimes(1);
    ended();
    await settle();
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
  });

  it('waits for a session that is only on its way, also over a player in between', async () => {
    let answer = (_: ReturnType<typeof sessionFixture>) => {};
    vi.mocked(api.startPlayback).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await open();
    next();
    await settle();
    next();
    await settle();
    expect(api.startPlayback).toHaveBeenCalledTimes(1);
    answer(sessionFixture('late'));
    await settle();
    expect(api.endPlayback).toHaveBeenCalledWith('late');
    // The one in between never needed a session.
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
  });

  it('does not wait forever', async () => {
    await openAndPlay();
    vi.mocked(api.endPlayback).mockReturnValueOnce(new Promise(() => {}));
    next();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(api.startPlayback).toHaveBeenCalledTimes(2);
  });
});

describe('the end', () => {
  it('is said once it is there, until the user goes back', async () => {
    await openAndPlay();
    playTo(video, 600);
    video.pause();
    video.dispatchEvent(new Event('ended'));
    expect(state).toMatchObject({ hasEnded: true, isPlaying: false });
    player.seek(100_000);
    expect(state.hasEnded).toBe(false);
    video.dispatchEvent(new Event('ended'));
    player.play();
    expect(state.hasEnded).toBe(false);
  });
});

describe('subtitles and audio', () => {
  const starts = () => vi.mocked(api.startPlayback).mock.calls.map(([body]) => body);
  const saves = () => vi.mocked(api.savePlaybackPreferences).mock.calls.map(([body]) => body);
  const selection = { audio: 1, subtitles: null, forcedSubtitles: null } as const;
  const ENGLISH = { language: 'en', forced: false, hearingImpaired: false };

  beforeEach(async () => {
    fakeTextTracks();
    let count = 0;
    vi.mocked(api.startPlayback).mockImplementation(async ({ audio = 1, subtitles = null }) => ({
      ...sessionFixture(`s${++count}`),
      audio: [audioFixture(1, 'en'), audioFixture(2, 'ja'), audioFixture(3, 'en', { commentary: true })],
      subtitles: [
        subtitlesFixture('4', 'en'),
        subtitlesFixture('5', 'de'),
        subtitlesFixture('6', 'en', { isPicture: true }),
      ],
      selection: { audio, subtitles, forcedSubtitles: null },
    }));
    vi.mocked(api.savePlaybackPreferences).mockResolvedValue(undefined);
    vi.mocked(api.subtitleCues).mockImplementation(async (_session, id) => ({
      cues: [{ startMs: 0, endMs: 600_000, text: `Text ${id}` }],
      untilMs: null,
    }));
    await openAndPlay(120_000);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows text without a new stream, and remembers the language', async () => {
    player.setSubtitles('4');
    expect(state.selection).toEqual({ ...selection, subtitles: '4' });
    await settle();
    expect(state.subtitleTexts).toEqual(['Text 4']);
    player.setSubtitles(null);
    expect(state.subtitleTexts).toEqual([]);
    expect(starts()).toHaveLength(1);
    expect(video.currentTime).toBe(120);
    expect(saves()).toEqual([{ subtitles: ENGLISH }, { subtitles: null }]);
  });

  it('starts again at the same place for another audio track, with the same subtitles', async () => {
    player.setSubtitles('5');
    playTo(video, 130);
    player.setAudio(2);
    expect(state.selection.audio).toBe(2);
    await settle();
    loaded(video, 600);
    await settle();
    expect(starts()[1]).toMatchObject({ audio: 2, subtitles: '5', positionMs: 130_000, replaces: 's1' });
    expect(video.currentTime).toBe(130);
    expect(state).toMatchObject({ phase: 'ready', subtitleTexts: ['Text 5'] });
    expect(saves().at(-1)).toEqual({ audio: { language: 'ja', audioDescription: false } });
  });

  it('starts again for subtitles that are part of the picture, and to be rid of them', async () => {
    player.setSubtitles('6');
    await settle();
    expect(starts()[1]).toMatchObject({ subtitles: '6' });
    expect(state.subtitleTexts).toEqual([]);
    player.setSubtitles('4');
    await settle();
    expect(starts()[2]).toMatchObject({ subtitles: '4' });
    loaded(video, 600);
    expect(state.subtitleTexts).toEqual(['Text 4']);
    expect(api.subtitleCues).toHaveBeenLastCalledWith('s3', '4', 120_000, expect.any(AbortSignal));
  });

  it('goes back to what played before when the server cannot do it', async () => {
    const busy = new ApiError(503, { error: 'conversion_busy' });
    vi.mocked(api.startPlayback).mockRejectedValueOnce(busy);
    player.setSubtitles('6');
    await settle();
    expect(state).toMatchObject({ phase: 'failed', error: busy });
    expect(saves()).toEqual([]);
    player.retry();
    await settle();
    expect(starts()[2]).not.toHaveProperty('subtitles');
    expect(state.selection).toEqual(selection);
  });

  it('drops the numbers it picked when the title gets another file', async () => {
    player.setSubtitles('5');
    player.setAudio(2);
    await settle();
    expect(starts()[1]).toMatchObject({ audio: 2, subtitles: '5', fileId: 'f1' });
    const next = vi.mocked(api.startPlayback).getMockImplementation()!;
    vi.mocked(api.startPlayback).mockImplementation(async (body) => ({ ...(await next(body)), fileId: 'f2' }));
    player.setMaxHeight(480);
    await settle();
    // The server sees which file they are about.
    expect(starts()[2]).toMatchObject({ audio: 2, subtitles: '5', fileId: 'f1' });
    player.setMaxHeight(720);
    await settle();
    expect(starts()[3]).toMatchObject({ fileId: 'f2' });
    expect(starts()[3]).not.toHaveProperty('audio');
    expect(starts()[3]).not.toHaveProperty('subtitles');
  });

  it('does not want the commentary of every film', async () => {
    player.setAudio(3);
    await settle();
    expect(starts()[1]).toMatchObject({ audio: 3 });
    expect(saves()).toEqual([]);
  });

  it('shifts the subtitles', async () => {
    player.setSubtitles('4');
    await settle();
    player.shiftSubtitles(-500);
    player.shiftSubtitles(-500);
    expect(state.subtitleDelayMs).toBe(-1_000);
    expect(state.subtitleTexts).toEqual(['Text 4']);
  });
});
