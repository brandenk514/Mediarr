import type { PlaybackSessionDto } from '@mediarr/shared';
import { api, ApiError } from './api';
import { errorCode } from './error-text';
import { release, takeOver } from './now-playing';
import { playableVideoFormats } from './playback-formats';
import { recordedNow } from './server-clock';
import { UnplayableError } from './unplayable-error';

/**
 * Plays one title in a `<video>` (#608): starts a session on the server (#606),
 * goes on where the user stopped, saves the position (#607), and starts over
 * from there when the connection or the session is lost.
 */

export interface VideoTitle {
  type: 'movie' | 'episode';
  id: string;
}

export type VideoPhase =
  | 'loading'
  | 'ready'
  /** The server can't be reached; it keeps trying. */
  | 'reconnecting'
  /** `VideoState.error` says why. Only `retry` goes on from here. */
  | 'failed';

export interface VideoState {
  phase: VideoPhase;
  /** What the user wants, also while it is still loading. */
  isPlaying: boolean;
  /** Ran out of data for the moment. */
  isWaiting: boolean;
  /** Null until it is known where the user stopped. */
  positionMs: number | null;
  durationMs: number | null;
  error: unknown;
}

export interface VideoPlayer {
  play(): void;
  pause(): void;
  toggle(): void;
  /** Also gets past a spot where the video broke. */
  seek(positionMs: number): void;
  /** From where the user is; does nothing until that is known. */
  skip(ms: number): void;
  retry(): void;
  /** Stops everything. The promise settles once the position is saved, or can't be. */
  close(): Promise<void>;
}

const SAVE_EVERY_MS = 10_000;
/** How long a video may wait for data before Mediarr asks what is wrong. */
const STALLED_AFTER_MS = 10_000;
/** So many of those in a row without any data, and the stream itself hangs. */
const STALLS_BEFORE_REOPENING = 2;
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
/** So much has to play before an earlier failure is forgotten. */
const RECOVERED_AFTER_MS = 5_000;

/** Two of the codes of `MediaError`. */
const DECODE_ERROR = 3;
const NOT_SUPPORTED_ERROR = 4;

/** The server did not answer, or only what stands in front of it did. */
function isConnectionLost(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 502 && error.status <= 504 && errorCode(error) === null;
}

export function createVideoPlayer(
  video: HTMLVideoElement,
  title: VideoTitle,
  onChange: (state: VideoState) => void,
): VideoPlayer {
  let state: VideoState = {
    phase: 'loading',
    isPlaying: true,
    isWaiting: false,
    positionMs: null,
    durationMs: null,
    error: null,
  };
  let session: PlaybackSessionDto | null = null;
  /** Counts the attempts to open the title; only the last one matters. */
  let attempt = 0;
  let isClosed = false;
  /** What the server has. */
  let savedMs: number | null = null;
  /** Settles once no save is on its way any more. */
  let saving: Promise<unknown> = Promise.resolve();
  /** In a row, without playing for a while in between. */
  let failures = 0;
  let failedAtMs = 0;
  let retries = 0;
  /** Since the last look at a video that waits. */
  let hasNewData = false;
  /** The browser put the page away, and may bring it back. */
  let wasLeft = false;
  let retryTimer: number | undefined;
  let stallTimer: number | undefined;
  let keepAliveTimer: number | undefined;

  function change(changes: Partial<VideoState>): void {
    state = { ...state, ...changes };
    if (!isClosed) onChange(state);
  }

  function endSession(): void {
    window.clearInterval(keepAliveTimer);
    if (session === null) return;
    // It ends by itself when this does not arrive.
    api.endPlayback(session.id).catch(() => undefined);
    session = null;
  }

  function save(): Promise<void> {
    const own = sendPosition();
    saving = Promise.all([saving, own]);
    return own;
  }

  async function sendPosition(): Promise<void> {
    const { positionMs, durationMs } = state;
    // Until something was played, the position is the server's own.
    if (positionMs === null || savedMs === null || positionMs === savedMs) return;
    const before = savedMs;
    savedMs = positionMs;
    try {
      await api.reportProgress({
        title,
        positionMs,
        durationMs: durationMs === null || durationMs < 1 ? null : durationMs,
        recordedAt: recordedNow(),
      });
    } catch {
      // The next round tries again, unless a later position was saved since.
      if (savedMs === positionMs) savedMs = before;
    }
  }

  /** Without its address, the browser stops playing and drops the connection. */
  function unload(): void {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  function fail(error: unknown): void {
    window.clearTimeout(stallTimer);
    endSession();
    change({ phase: 'failed', isWaiting: false, error });
    // It would go on behind the message with what it has loaded.
    unload();
  }

  /** From the start, or again from where the user is now. */
  async function open(): Promise<void> {
    const own = ++attempt;
    const isOutdated = () => isClosed || own !== attempt;
    window.clearTimeout(retryTimer);
    window.clearTimeout(stallTimer);
    endSession();
    if (state.phase !== 'reconnecting') change({ phase: 'loading' });
    try {
      if (savedMs === null) {
        const progress = await api.titleProgress(title.type, title.id);
        if (isOutdated()) return;
        savedMs = progress.positionMs ?? 0;
        // The user may have picked another place in the meantime.
        change({ positionMs: state.positionMs ?? savedMs });
      }
      const started = await api.startPlayback({ title, formats: playableVideoFormats(video) });
      if (isOutdated()) {
        api.endPlayback(started.id).catch(() => undefined);
        return;
      }
      session = started;
      if (failures === 0) retries = 0;
      keepAliveTimer = window.setInterval(
        () => void checkSession(),
        started.keepAliveSeconds * 1000,
      );
      change({ phase: 'loading', durationMs: started.durationMs, error: null });
      video.src = started.streamUrl;
      // Without this, Safari on a phone waits for a tap before it loads anything.
      video.load();
      watchStall();
    } catch (error) {
      if (isOutdated()) return;
      if (isConnectionLost(error)) onConnectionLost();
      else fail(error);
    }
  }

  /** What broke before was the connection then, and says nothing about the file. */
  function onConnectionLost(): void {
    failures = 0;
    reconnectLater();
  }

  function reconnectLater(): void {
    window.clearTimeout(stallTimer);
    endSession();
    change({ phase: 'reconnecting' });
    const delay = RETRY_DELAYS_MS[Math.min(retries, RETRY_DELAYS_MS.length - 1)];
    retries += 1;
    window.clearTimeout(retryTimer);
    retryTimer = window.setTimeout(() => void open(), delay);
  }

  /** Keeps the session, and finds out when it or the connection is gone. */
  async function checkSession(hasStopped = false): Promise<void> {
    if (session === null) return;
    const { id } = session;
    try {
      await api.keepPlaybackAlive(id);
    } catch (error) {
      if (isClosed || session?.id !== id) return;
      // Ended, for example because the server restarted or the computer slept.
      if (error instanceof ApiError && error.status === 404) void open();
      else if (isConnectionLost(error)) {
        // As long as it plays from what it has loaded, that is no trouble yet.
        if (hasStopped || state.isWaiting || state.phase === 'loading') onConnectionLost();
      }
    }
  }

  /** The browser can't play what it got, unless the server is what it can't reach. */
  async function giveUp(): Promise<void> {
    if (session === null) return;
    const { id } = session;
    await checkSession(true);
    if (!isClosed && session?.id === id) fail(new UnplayableError());
  }

  /** For as long as the video waits for data. */
  function watchStall(stalls = 0): void {
    window.clearTimeout(stallTimer);
    hasNewData = false;
    stallTimer = window.setTimeout(() => {
      // A slow connection is not a dead one: starting over would lose what came.
      const inARow = hasNewData ? 0 : stalls + 1;
      if (inARow >= STALLS_BEFORE_REOPENING) {
        void open();
        return;
      }
      void checkSession();
      watchStall(inARow);
    }, STALLED_AFTER_MS);
  }

  function stopWaiting(): void {
    window.clearTimeout(stallTimer);
    if (state.isWaiting) change({ isWaiting: false });
  }

  function startVideo(): void {
    video.play().catch((error: unknown) => {
      // Without a click before it, such as after a reload, a browser refuses to
      // start by itself. The user then presses Play.
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        change({ isPlaying: false });
      }
    });
  }

  function play(): void {
    change({ isPlaying: true });
    if (state.phase === 'ready') startVideo();
  }

  function pause(): void {
    change({ isPlaying: false });
    video.pause();
  }

  const isReady = () => state.phase === 'ready';

  const listeners: [EventTarget, string, () => void][] = [
    [
      video,
      'loadedmetadata',
      () => {
        if (session === null) return;
        window.clearTimeout(stallTimer);
        if (Number.isFinite(video.duration)) {
          change({ durationMs: Math.round(video.duration * 1000) });
        }
        const { positionMs, durationMs } = state;
        const startMs = Math.min(positionMs ?? 0, durationMs ?? Infinity);
        if (startMs > 0) video.currentTime = startMs / 1000;
        change({ phase: 'ready' });
        if (state.isPlaying) startVideo();
      },
    ],
    [
      video,
      'timeupdate',
      () => {
        if (!isReady()) return;
        const positionMs = Math.round(video.currentTime * 1000);
        // Further on or elsewhere: past a damaged spot, or connected again.
        if (failures > 0 && Math.abs(positionMs - failedAtMs) > RECOVERED_AFTER_MS) {
          failures = 0;
          retries = 0;
        }
        change({ positionMs });
      },
    ],
    [
      video,
      'play',
      () => {
        takeOver(pause);
        if (isReady()) change({ isPlaying: true });
      },
    ],
    [
      video,
      'pause',
      () => {
        // Also when the browser did it, such as when headphones are unplugged.
        if (!isReady()) return;
        change({ isPlaying: false });
        void save();
      },
    ],
    [
      video,
      'waiting',
      () => {
        if (!isReady()) return;
        change({ isWaiting: true });
        watchStall();
      },
    ],
    [
      video,
      'progress',
      () => {
        hasNewData = true;
      },
    ],
    [video, 'playing', stopWaiting],
    [video, 'canplay', stopWaiting],
    [
      video,
      'error',
      () => {
        if (session === null) return;
        const code = video.error?.code;
        failures += 1;
        failedAtMs = state.positionMs ?? 0;
        change({ isWaiting: false });
        // Browsers say "not supported" for a lost connection too. Starting over
        // tells the two apart: the server then answers, or it doesn't.
        if (failures === 1) void open();
        else if (code === DECODE_ERROR) fail(new UnplayableError());
        else if (code === NOT_SUPPORTED_ERROR) void giveUp();
        else reconnectLater();
      },
    ],
    [
      window,
      'online',
      () => {
        if (state.phase === 'reconnecting' || state.isWaiting) void open();
      },
    ],
    [
      document,
      'visibilitychange',
      () => {
        // On a phone, this can be the last thing the page hears.
        if (document.visibilityState === 'hidden') void save();
        else void checkSession();
      },
    ],
    [
      window,
      'pagehide',
      () => {
        void save();
        // Ready for the way back, when the browser kept the page.
        change({ isPlaying: false });
        wasLeft = true;
        // An answer that is still on its way belongs to the page that was left.
        attempt += 1;
        endSession();
      },
    ],
    [
      window,
      'pageshow',
      () => {
        if (!wasLeft) return;
        wasLeft = false;
        if (state.phase !== 'failed') void open();
      },
    ],
  ];
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener);
  const saveTimer = window.setInterval(() => void save(), SAVE_EVERY_MS);
  void open();

  function retry(): void {
    failures = 0;
    void open();
  }

  function seek(positionMs: number): void {
    const target = Math.min(Math.max(positionMs, 0), state.durationMs ?? Infinity);
    change({ positionMs: Math.round(target) });
    if (isReady()) video.currentTime = target / 1000;
    // Only this one spot may be damaged.
    else if (state.phase === 'failed' && state.error instanceof UnplayableError) retry();
  }

  return {
    play,
    pause,
    toggle() {
      if (state.isPlaying) pause();
      else play();
    },
    seek,
    skip(ms) {
      // Counting from 0 instead would lose the place where the user stopped.
      if (state.positionMs !== null) seek(state.positionMs + ms);
    },
    retry,
    async close() {
      isClosed = true;
      window.clearInterval(saveTimer);
      window.clearTimeout(retryTimer);
      window.clearTimeout(stallTimer);
      for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
      release(pause);
      endSession();
      unload();
      await Promise.all([save(), saving]);
      // Once more, in case one of them did not arrive.
      await save();
    },
  };
}
