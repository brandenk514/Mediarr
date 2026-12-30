import { DEFAULT_CONVERTED_HEIGHT, type PlaybackSessionDto } from '@mediarr/shared';
import { api, ApiError } from './api';
import { errorCode } from './error-text';
import { storedMaxHeight, storeMaxHeight } from './device-quality';
import { release, takeOver } from './now-playing';
import { playableAudioFormats, playableVideoFormats } from './playback-formats';
import { loadSegments, playableSegments } from './segment-stream';
import { recordedNow } from './server-clock';
import { UnplayableError } from './unplayable-error';

/**
 * Plays one title in a `<video>` (#608): starts a session on the server (#606),
 * goes on where the user stopped, saves the position (#607), and starts over
 * from there when the connection or the session is lost. A title that the server
 * converts (#609) comes as a stream that begins near the position, and a new one
 * is started for places that it has not reached.
 *
 * It plays the sound of a track in an `<audio>` as well (#613). The queue
 * around it is in `audio-player.ts`.
 */

export interface VideoTitle {
  /** The server keeps no position for a track. */
  type: 'movie' | 'episode' | 'track';
  id: string;
}

export interface VideoStart {
  /** False to load it only. */
  isPlaying?: boolean;
  /** For a track; other titles go on where the user stopped. */
  positionMs?: number;
  /**
   * `released` of the player that had the video before. Its conversion counts
   * until it has ended, and the server may not have room for another one (#612).
   */
  before?: Promise<void>;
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
  /** It played to its end, and nobody has gone back since. */
  hasEnded: boolean;
  /** Null until it is known where the user stopped. */
  positionMs: number | null;
  durationMs: number | null;
  /** Null until the server has answered. */
  quality: PlaybackSessionDto['quality'] | null;
  /** The server makes another picture while it plays, which may take it too long. */
  isConverted: boolean;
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
  /** One of `VideoState.quality`, kept for the titles after this one. */
  setMaxHeight(height: number | null): void;
  retry(): void;
  /** Stops everything. The promise settles once the position is saved, or can't be. */
  close(): Promise<void>;
  /** After `close`: settles once the server has ended every session of this player. */
  released(): Promise<void>;
}

const SAVE_EVERY_MS = 10_000;
/** How long a video may wait for data before Mediarr asks what is wrong. */
const STALLED_AFTER_MS = 10_000;
/** So many of those in a row without any data, and the stream itself hangs. */
const STALLS_BEFORE_REOPENING = 2;
/** The server may be slow to convert, and starting over would make it slower. */
const STALLS_BEFORE_CONVERTING_AGAIN = 6;
/** Several steps in a row are one way to one place. */
const MOVE_AFTER_MS = 300;
/** An answer that takes longer is not waited for before asking for another place. */
const PATIENCE_MS = 3_000;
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
  video: HTMLMediaElement,
  title: VideoTitle,
  onChange: (state: VideoState) => void,
  start: VideoStart = {},
): VideoPlayer {
  let state: VideoState = {
    phase: 'loading',
    isPlaying: start.isPlaying ?? true,
    isWaiting: false,
    hasEnded: false,
    positionMs: title.type === 'track' ? (start.positionMs ?? 0) : null,
    durationMs: null,
    quality: null,
    isConverted: false,
    error: null,
  };
  let session: PlaybackSessionDto | null = null;
  /** One that the next session takes the place of. */
  let oldSessionId: string | null = null;
  /**
   * Settles once the server has answered the last request for a session, and has
   * ended that one if it came too late.
   */
  let starting: Promise<unknown> = start.before ?? Promise.resolve();
  /** Settles once the server has ended the session that was there on closing. */
  let ending: Promise<unknown> = Promise.resolve();
  /** Takes the stream out of the video. */
  let detach = () => {};
  let maxHeight = storedMaxHeight();
  /** The browser broke on what it said it can play, so the server converts everything. */
  let isCautious = false;
  /** Counts the attempts to open the title; only the last one matters. */
  let attempt = 0;
  let isClosed = false;
  /** What the server has. Stays null for a track, which is then never saved. */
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
  let moveTimer: number | undefined;
  let patienceTimer: number | undefined;
  /** A new stream is about to be asked for; the old one no longer counts. */
  let isMoving = false;

  function change(changes: Partial<VideoState>): void {
    state = { ...state, ...changes };
    if (!isClosed) onChange(state);
  }

  /** The server is told with the next request, so that it never has both at once. */
  function retireSession(): void {
    window.clearInterval(keepAliveTimer);
    if (session === null) return;
    oldSessionId = session.id;
    session = null;
  }

  /** It ends by itself when this does not arrive. */
  function end(id: string): Promise<void> {
    return api.endPlayback(id).catch(() => undefined);
  }

  async function endSession(): Promise<void> {
    retireSession();
    if (oldSessionId === null) return;
    const id = oldSessionId;
    oldSessionId = null;
    await end(id);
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
    if (title.type === 'track') return;
    const before = savedMs;
    savedMs = positionMs;
    try {
      await api.reportProgress({
        title: { type: title.type, id: title.id },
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
    detach();
    detach = () => {};
    video.removeAttribute('src');
    video.load();
  }

  function fail(error: unknown): void {
    window.clearTimeout(stallTimer);
    void endSession();
    change({ phase: 'failed', isWaiting: false, error });
    // It would go on behind the message with what it has loaded.
    unload();
  }

  /** Asks the server for the title, from where the user is now. */
  async function startSession(): Promise<PlaybackSessionDto> {
    const segments = playableSegments(video);
    const started = await api.startPlayback({
      title,
      ...(isCautious
        ? { formats: [], segments: { video: [], audio: [] } }
        : {
            formats:
              title.type === 'track' ? playableAudioFormats(video) : playableVideoFormats(video),
            segments,
          }),
      maxHeight,
      positionMs: state.positionMs,
      replaces: oldSessionId,
    });
    oldSessionId = null;
    return started;
  }

  /** From the start, or again from where the user is now. */
  async function open(): Promise<void> {
    const own = ++attempt;
    const isOutdated = () => isClosed || own !== attempt;
    window.clearTimeout(retryTimer);
    window.clearTimeout(stallTimer);
    window.clearTimeout(moveTimer);
    isMoving = false;
    retireSession();
    if (state.phase !== 'reconnecting') change({ phase: 'loading' });
    // It would go on with what it has loaded until the new stream is there.
    video.pause();
    try {
      if (savedMs === null && title.type !== 'track') {
        const progress = await api.titleProgress(title.type, title.id);
        if (isOutdated()) return;
        savedMs = progress.positionMs ?? 0;
        // The user may have picked another place in the meantime.
        change({ positionMs: state.positionMs ?? savedMs });
      }
      // Its session has to be known before this one can take its place.
      await Promise.race([
        starting,
        new Promise((resolve) => (patienceTimer = window.setTimeout(resolve, PATIENCE_MS))),
      ]);
      window.clearTimeout(patienceTimer);
      if (isOutdated()) return;
      const askedMs = state.positionMs;
      const request = startSession();
      const answered = request.then(
        ({ id }) => (isClosed ? end(id) : undefined),
        () => undefined,
      );
      starting = answered;
      const started = await request;
      if (isClosed) return;
      if (wasLeft) {
        void end(started.id);
        return;
      }
      if (isOutdated()) {
        // Unless the next request went out already, it can tell the server.
        if (starting === answered) oldSessionId = started.id;
        else void end(started.id);
        return;
      }
      session = started;
      if (started.conversion !== null && state.positionMs !== askedMs) {
        // The user went elsewhere, where this stream may never get to.
        void open();
        return;
      }
      if (failures === 0) retries = 0;
      keepAliveTimer = window.setInterval(
        () => void checkSession(),
        started.keepAliveSeconds * 1000,
      );
      change({
        phase: 'loading',
        durationMs: started.durationMs,
        quality: started.quality,
        isConverted: started.conversion?.picture ?? false,
        error: null,
      });
      load(started);
      watchStall();
    } catch (error) {
      if (isOutdated()) return;
      if (isConnectionLost(error)) onConnectionLost();
      else fail(error);
    }
  }

  function load({ id, streamUrl, conversion }: PlaybackSessionDto): void {
    detach();
    detach = () => {};
    if (conversion !== null) {
      const startSeconds = Math.max(0, (state.positionMs ?? 0) - conversion.startMs) / 1000;
      detach = loadSegments(video, streamUrl, startSeconds, () => {
        if (session?.id === id) onBroken(NOT_SUPPORTED_ERROR);
      });
      return;
    }
    video.src = streamUrl;
    // Without this, Safari on a phone waits for a tap before it loads anything.
    video.load();
  }

  /** Where in the title the video begins. */
  const offsetMs = () => session?.conversion?.startMs ?? 0;

  /** What broke before was the connection then, and says nothing about the file. */
  function onConnectionLost(): void {
    failures = 0;
    reconnectLater();
  }

  function reconnectLater(): void {
    window.clearTimeout(stallTimer);
    window.clearTimeout(moveTimer);
    isMoving = false;
    retireSession();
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
    const { id, streamUrl, conversion } = session;
    const isOutdated = () => isClosed || session?.id !== id;
    await checkSession(true);
    if (isOutdated()) return;
    const isFullyConverted = conversion !== null && conversion.picture && conversion.sound;
    if (!isCautious && !isFullyConverted && playableSegments(video) !== null) {
      isCautious = true;
      void open();
      return;
    }
    let error: unknown = new UnplayableError();
    if (conversion !== null) {
      try {
        await api.checkStream(streamUrl);
      } catch (reason) {
        // The server knows better, such as that its disk is full.
        if (reason instanceof ApiError && errorCode(reason) !== null) error = reason;
      }
      if (isOutdated()) return;
    }
    fail(error);
  }

  function onBroken(code: number | undefined): void {
    if (session === null) return;
    failures += 1;
    failedAtMs = state.positionMs ?? 0;
    change({ isWaiting: false });
    // Browsers say "not supported" for a lost connection too. Starting over
    // tells the two apart: the server then answers, or it doesn't.
    if (failures === 1) void open();
    else if (code === DECODE_ERROR || code === NOT_SUPPORTED_ERROR) void giveUp();
    else reconnectLater();
  }

  /** For as long as the video waits for data. */
  function watchStall(stalls = 0): void {
    window.clearTimeout(stallTimer);
    hasNewData = false;
    stallTimer = window.setTimeout(() => {
      // A slow connection is not a dead one: starting over would lose what came.
      const inARow = hasNewData ? 0 : stalls + 1;
      const limit =
        (session?.conversion ?? null) === null
          ? STALLS_BEFORE_REOPENING
          : STALLS_BEFORE_CONVERTING_AGAIN;
      if (inARow >= limit) {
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
    takeOver(pause);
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
        if (session === null || isMoving) return;
        window.clearTimeout(stallTimer);
        // A stream that is still being made knows only how long it is so far.
        if (session.conversion === null && Number.isFinite(video.duration)) {
          change({ durationMs: Math.round(video.duration * 1000) });
        }
        const { positionMs, durationMs } = state;
        const startMs = Math.min(positionMs ?? 0, durationMs ?? Infinity) - offsetMs();
        // Safari starts a stream that is still being made near its end.
        if (startMs > 0 || session.conversion !== null) {
          video.currentTime = Math.max(0, startMs) / 1000;
        }
        change({ phase: 'ready' });
        if (state.isPlaying) startVideo();
      },
    ],
    [
      video,
      'timeupdate',
      () => {
        if (!isReady()) return;
        const positionMs = offsetMs() + Math.round(video.currentTime * 1000);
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
        if (isReady()) change({ isPlaying: true, hasEnded: false });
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
      'ended',
      () => {
        if (isReady()) change({ hasEnded: true });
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
        onBroken(video.error?.code);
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
        void endSession();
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
  // Before it has loaded: a video that starts in the meantime has to stop it.
  if (title.type === 'track' && state.isPlaying) takeOver(pause);
  void open();

  function retry(): void {
    failures = 0;
    void open();
  }

  /** Whether the video can go there without a new stream. */
  function hasLoaded(positionMs: number): boolean {
    const seconds = (positionMs - offsetMs()) / 1000;
    const { buffered } = video;
    for (let index = 0; index < buffered.length; index += 1) {
      if (seconds >= buffered.start(index) && seconds < buffered.end(index)) return true;
    }
    return false;
  }

  /** Has the server convert from another place on. */
  function moveSoon(): void {
    isMoving = true;
    window.clearTimeout(stallTimer);
    change({ phase: 'loading', isWaiting: false });
    video.pause();
    window.clearTimeout(moveTimer);
    moveTimer = window.setTimeout(() => void open(), MOVE_AFTER_MS);
  }

  function seek(positionMs: number): void {
    const target = Math.min(Math.max(positionMs, 0), state.durationMs ?? Infinity);
    change({ positionMs: Math.round(target), hasEnded: false });
    const isConversion = (session?.conversion ?? null) !== null;
    if (isConversion && !(isReady() && hasLoaded(target))) moveSoon();
    else if (isReady()) video.currentTime = (target - offsetMs()) / 1000;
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
    setMaxHeight(height) {
      // The best of this title is no limit for the ones after it, unless it is
      // more than the server converts to without being asked.
      const isBest = height === state.quality?.options[0];
      maxHeight = isBest && (height ?? 0) <= DEFAULT_CONVERTED_HEIGHT ? null : height;
      storeMaxHeight(maxHeight);
      void open();
    },
    retry,
    async close() {
      isClosed = true;
      window.clearInterval(saveTimer);
      window.clearTimeout(retryTimer);
      window.clearTimeout(stallTimer);
      window.clearTimeout(moveTimer);
      window.clearTimeout(patienceTimer);
      for (const [target, type, listener] of listeners) target.removeEventListener(type, listener);
      release(pause);
      ending = endSession();
      unload();
      await Promise.all([save(), saving]);
      // Once more, in case one of them did not arrive.
      await save();
    },
    async released() {
      await Promise.all([starting, ending]);
    },
  };
}
