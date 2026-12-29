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
  seek(positionMs: number): void;
  retry(): void;
  /** Stops everything. The promise settles once the position is saved, or can't be. */
  close(): Promise<void>;
}

const SAVE_EVERY_MS = 10_000;
/** How long a video may wait for data before Mediarr asks what is wrong. */
const STALLED_AFTER_MS = 10_000;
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
  /** In a row, without playing for a while in between. */
  let failures = 0;
  let failedAtMs = 0;
  let retries = 0;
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

  async function save(): Promise<void> {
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

  function fail(error: unknown): void {
    endSession();
    change({ phase: 'failed', isWaiting: false, error });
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
    } catch (error) {
      if (isOutdated()) return;
      if (isConnectionLost(error)) reconnectLater();
      else fail(error);
    }
  }

  function reconnectLater(): void {
    endSession();
    change({ phase: 'reconnecting' });
    const delay = RETRY_DELAYS_MS[Math.min(retries, RETRY_DELAYS_MS.length - 1)];
    retries += 1;
    window.clearTimeout(retryTimer);
    retryTimer = window.setTimeout(() => void open(), delay);
  }

  /** Keeps the session, and finds out when it or the connection is gone. */
  async function checkSession(): Promise<void> {
    if (session === null) return;
    const { id } = session;
    try {
      await api.keepPlaybackAlive(id);
    } catch (error) {
      if (isClosed || session?.id !== id) return;
      // Ended, for example because the server restarted or the computer slept.
      if (error instanceof ApiError && error.status === 404) void open();
      else if (state.isWaiting && isConnectionLost(error)) reconnectLater();
    }
  }

  function watchStall(): void {
    window.clearTimeout(stallTimer);
    stallTimer = window.setTimeout(() => {
      void checkSession();
      watchStall();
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
    [video, 'playing', stopWaiting],
    [video, 'canplay', stopWaiting],
    [
      video,
      'error',
      () => {
        if (session === null) return;
        const isBroken =
          video.error?.code === DECODE_ERROR || video.error?.code === NOT_SUPPORTED_ERROR;
        failures += 1;
        failedAtMs = state.positionMs ?? 0;
        change({ isWaiting: false });
        // Browsers say "not supported" for a lost connection too. Starting over
        // tells the two apart: the server then answers, or it doesn't.
        if (failures === 1) void open();
        else if (isBroken) fail(new UnplayableError());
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
        endSession();
      },
    ],
    [
      window,
      'pageshow',
      () => {
        if (isReady() && session === null) void open();
      },
    ],
  ];
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener);
  const saveTimer = window.setInterval(() => void save(), SAVE_EVERY_MS);
  void open();

  return {
    play,
    pause,
    toggle() {
      if (state.isPlaying) pause();
      else play();
    },
    seek(positionMs) {
      const target = Math.min(Math.max(positionMs, 0), state.durationMs ?? Infinity);
      change({ positionMs: Math.round(target) });
      if (isReady()) video.currentTime = target / 1000;
    },
    retry() {
      failures = 0;
      void open();
    },
    async close() {
      isClosed = true;
      window.clearInterval(saveTimer);
      window.clearTimeout(retryTimer);
      window.clearTimeout(stallTimer);
      for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
      release(pause);
      endSession();
      // Without its address, the browser drops the connection as well.
      video.pause();
      video.removeAttribute('src');
      video.load();
      await save();
    },
  };
}
