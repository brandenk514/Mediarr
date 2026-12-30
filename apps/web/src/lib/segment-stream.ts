import type { PlaybackStartRequest } from '@mediarr/shared';
import { playableCodecs } from './playback-formats';

/**
 * Streams in segments (HLS), which the server makes of files that the browser
 * cannot play (#609). hls.js feeds them to the browser, and is loaded only when
 * there is one to play. An older iPhone plays them without it, and has to.
 */

type MediaSourceType = Pick<typeof MediaSource, 'isTypeSupported'>;

function mediaSource(): MediaSourceType | undefined {
  // Newer iPhones have the managed kind only, and Safari on a Mac both.
  const { ManagedMediaSource } = window as { ManagedMediaSource?: MediaSourceType };
  return ManagedMediaSource ?? window.MediaSource;
}

/** What can be in the segments. Null when this browser cannot play any. */
export function playableSegments(video: HTMLMediaElement): NonNullable<PlaybackStartRequest['segments']> | null {
  const source = mediaSource();
  if (source !== undefined) return playableCodecs((type) => source.isTypeSupported(type));
  if (video.canPlayType('application/vnd.apple.mpegurl') === '') return null;
  return playableCodecs((type) => video.canPlayType(type) !== '');
}

/** The first answer comes when the server has converted enough to start with. */
const PLAYLIST_POLICY = {
  default: {
    maxTimeToFirstByteMs: 60_000,
    maxLoadTimeMs: 60_000,
    timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
    errorRetry: { maxNumRetry: 2, retryDelayMs: 1_000, maxRetryDelayMs: 4_000 },
  },
};

/** So close to its end, a browser waits for more. */
const RUN_OUT_SECONDS = 0.5;

function hasRunOut({ buffered, currentTime }: HTMLMediaElement): boolean {
  for (let index = 0; index < buffered.length; index += 1) {
    // Streams begin a moment after 0, so a place just before counts as well.
    const isIn = currentTime >= buffered.start(index) - RUN_OUT_SECONDS;
    if (isIn && buffered.end(index) - currentTime > RUN_OUT_SECONDS) return false;
  }
  return true;
}

/** Calls `then` once the video has played what it has loaded. Returns how to stop that. */
function whenRunOut(video: HTMLMediaElement, then: () => void): () => void {
  const events = ['timeupdate', 'waiting', 'ended'];
  const stop = () => {
    for (const event of events) video.removeEventListener(event, check);
  };
  function check(): void {
    if (!hasRunOut(video)) return;
    stop();
    then();
  }
  for (const event of events) video.addEventListener(event, check);
  check();
  return stop;
}

/**
 * Loads the stream into the video. `onFail` is called when it cannot go on,
 * and what has loaded was played.
 * The returned function takes the stream out again.
 */
export function loadSegments(
  video: HTMLMediaElement,
  url: string,
  startSeconds: number,
  onFail: () => void,
): () => void {
  if (mediaSource() === undefined) {
    video.src = url;
    video.load();
    return () => undefined;
  }
  let isOver = false;
  let destroy = () => {};
  import('hls.js/light').then(
    ({ default: Hls }) => {
      if (isOver) return;
      const hls = new Hls({
        startPosition: startSeconds,
        // The server is told what is needed next, and works only so far ahead.
        maxBufferLength: 60,
        backBufferLength: 60,
        lowLatencyMode: false,
        manifestLoadPolicy: PLAYLIST_POLICY,
        playlistLoadPolicy: PLAYLIST_POLICY,
      });
      let stopWaiting = () => {};
      destroy = () => {
        stopWaiting();
        hls.destroy();
      };
      hls.on(Hls.Events.ERROR, (_event, { fatal, type }) => {
        if (!fatal || isOver) return;
        stopWaiting();
        // The server has no more, which does not matter before the viewer gets there.
        if (type === Hls.ErrorTypes.NETWORK_ERROR) stopWaiting = whenRunOut(video, onFail);
        else onFail();
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    },
    () => {
      if (!isOver) onFail();
    },
  );
  return () => {
    isOver = true;
    destroy();
  };
}
