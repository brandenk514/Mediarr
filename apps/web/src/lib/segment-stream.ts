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
export function playableSegments(video: HTMLVideoElement): NonNullable<PlaybackStartRequest['segments']> | null {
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

/**
 * Loads the stream into the video. `onFail` is called when it cannot go on.
 * The returned function takes the stream out again.
 */
export function loadSegments(
  video: HTMLVideoElement,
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
      destroy = () => hls.destroy();
      hls.on(Hls.Events.ERROR, (_event, { fatal }) => {
        if (fatal && !isOver) onFail();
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
