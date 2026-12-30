import { PLAYBACK_CONTAINER, type PlaybackContainer, type PlaybackFormat } from '@mediarr/shared';
import { extensionOf } from '../download-import/layout.js';
import type { AudioTrack, FileDetails, VideoTrack } from '../library-details/details.js';

/** Which files a browser can play as they are, and which is the best (issue #606). */

const CONTENT_TYPES: Record<PlaybackContainer, { video: string; audio: string }> = {
  // Also for .mov: it is the same format, and browsers refuse video/quicktime.
  mp4: { video: 'video/mp4', audio: 'audio/mp4' },
  webm: { video: 'video/webm', audio: 'audio/webm' },
  matroska: { video: 'video/x-matroska', audio: 'audio/x-matroska' },
  mpegts: { video: 'video/mp2t', audio: 'video/mp2t' },
  ogg: { video: 'video/ogg', audio: 'audio/ogg' },
  mp3: { video: 'audio/mpeg', audio: 'audio/mpeg' },
  flac: { video: 'audio/flac', audio: 'audio/flac' },
  wav: { video: 'audio/wav', audio: 'audio/wav' },
  aac: { video: 'audio/aac', audio: 'audio/aac' },
};

/** Null for a container that no browser plays, such as AVI. */
export function playbackContainer(details: FileDetails, path: string): PlaybackContainer | null {
  // ffmpeg has one name for both, and does not say which one the file claims to be.
  if (details.container === 'matroska' && extensionOf(path) === 'webm') return 'webm';
  return PLAYBACK_CONTAINER.safeParse(details.container).data ?? null;
}

export function contentType(container: PlaybackContainer, details: FileDetails): string {
  // eslint-disable-next-line security/detect-object-injection -- a value of our own enum
  return CONTENT_TYPES[container][details.video === null ? 'audio' : 'video'];
}

/** Colors at half the resolution, the only kind that every browser decodes. */
const COMMON_PIXELS = /^(?:yuvj?420p|nv12$|p010)/;

/** Whether a player that knows these codecs shows the picture as it should be. */
export function canPlayPicture(video: VideoTrack, codecs: PlaybackFormat['video']): boolean {
  const depth = video.bitDepth ?? 8;
  const known = codecs.some(
    ({ codec, maxBitDepth }) => codec === video.codec && depth <= maxBitDepth,
  );
  if (!known) return false;
  if (video.pixelFormat !== null && !COMMON_PIXELS.test(video.pixelFormat)) return false;
  // Without a fallback, a player that ignores Dolby Vision shows green and purple.
  return video.dolbyVision === null || video.dolbyVision.fallback !== null;
}

/** The one a browser starts with. */
export function mainAudio({ audio }: FileDetails): AudioTrack | undefined {
  return audio.find((entry) => entry.default) ?? audio[0];
}

export function canPlay(
  details: FileDetails,
  container: PlaybackContainer,
  formats: readonly PlaybackFormat[],
): boolean {
  return formats.some((format) => {
    if (format.container !== container) return false;
    if (details.video !== null && !canPlayPicture(details.video, format.video)) return false;
    // A file with a playable picture and no playable sound would play in silence.
    const track = mainAudio(details);
    return track === undefined || (track.codec !== null && format.audio.includes(track.codec));
  });
}

/** Sorts the best file first: the larger picture, then more data for each second. */
export function compareQuality(a: FileDetails, b: FileDetails): number {
  const pixels = ({ video }: FileDetails) => (video?.width ?? 0) * (video?.height ?? 0);
  return pixels(b) - pixels(a) || (b.bitRate ?? 0) - (a.bitRate ?? 0);
}
