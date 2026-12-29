import {
  PLAYBACK_HEIGHTS,
  type PlaybackContainer,
  type PlaybackSessionDto,
  type PlaybackStartRequest,
} from '@mediarr/shared';
import type { AudioTrack, FileDetails, VideoTrack } from '../library-details/details.js';
import { canPlay, canPlayPicture, compareQuality, mainAudio } from './formats.js';

/**
 * How a file gets to a browser (issue #609), with as little work as possible:
 * as it is, else packed anew, else with other sound, else with another picture.
 */

export type Wishes = Pick<PlaybackStartRequest, 'formats' | 'segments' | 'maxHeight'>;

export interface ConversionPlan {
  /** Null for music. */
  picture: { track: VideoTrack; /** Null leaves it as it is. */ height: number | null } | null;
  sound: { track: AudioTrack; convert: boolean } | null;
}

export interface Plan {
  /** Null when the file plays as it is. */
  conversion: ConversionPlan | null;
  quality: PlaybackSessionDto['quality'];
}

/**
 * Converting a larger picture without a graphics card is slower than playing
 * it on most servers, so it takes a user who asks for it.
 */
const DEFAULT_CONVERTED_HEIGHT = 1080;

/** From other containers, such as AVI, the pictures come without usable times. */
const COPYABLE_CONTAINERS = ['matroska', 'mp4', 'mpegts'];
/** What players of segments and ffmpeg's MP4 agree on. */
const COPYABLE_VIDEO = ['h264', 'hevc', 'av1', 'vp9'];
const COPYABLE_AUDIO = ['aac', 'ac3', 'eac3', 'flac', 'opus'];

/** 1080 for 1920×800 too: films are cut at the top and bottom, not at the sides. */
export function nominalHeight({ width, height }: VideoTrack): number {
  const nominal = Math.max(height ?? 0, Math.round(((width ?? 0) * 9) / 16));
  const near = [2160, ...PLAYBACK_HEIGHTS].find((step) => Math.abs(nominal - step) <= step * 0.1);
  return near ?? Math.max(nominal, 1);
}

/** Null when Mediarr cannot make the browser play it. */
export function planPlayback(
  details: FileDetails,
  container: PlaybackContainer | null,
  { formats, segments, maxHeight }: Wishes,
): Plan | null {
  const { video } = details;
  const height = video === null ? null : nominalHeight(video);
  const isSmallEnough = height === null || height <= (maxHeight ?? Infinity);
  const plays = container !== null && canPlay(details, container, formats);
  const keepsPicture =
    video === null ||
    plays ||
    (segments != null &&
      COPYABLE_CONTAINERS.includes(details.container) &&
      COPYABLE_VIDEO.includes(video.codec ?? '') &&
      canPlayPicture(video, segments.video));
  // Its colors cannot be converted either.
  const isConvertible =
    segments != null && (video === null || video.dolbyVision?.fallback !== null);

  const lower = PLAYBACK_HEIGHTS.filter((step) => isConvertible && step < (height ?? 0));
  const options = [keepsPicture ? null : height, ...lower];
  if (plays && isSmallEnough) {
    return { conversion: null, quality: { options, current: null } };
  }
  if (!isConvertible) return null;

  const track = mainAudio(details);
  const sound: ConversionPlan['sound'] = track === undefined ? null : {
    track,
    convert:
      !COPYABLE_CONTAINERS.includes(details.container) ||
      !COPYABLE_AUDIO.includes(track.codec ?? '') ||
      !segments.audio.includes(track.codec ?? ''),
  };
  if (video === null || height === null) {
    return { conversion: { picture: null, sound }, quality: { options, current: null } };
  }
  const target =
    keepsPicture && isSmallEnough
      ? null
      : Math.min(height, maxHeight ?? DEFAULT_CONVERTED_HEIGHT);
  return {
    conversion: { picture: { track: video, height: target }, sound },
    // A height that is no step comes from an older choice, or from another client.
    quality: {
      options,
      current:
        target === null ? null : (options.find((option) => option !== null && option <= target) ?? target),
    },
  };
}

/** What the user gets to see, which is less than the file has when it is converted. */
function shownHeight(details: FileDetails, { conversion }: Plan): number {
  const converted = conversion?.picture?.height ?? null;
  if (converted !== null) return converted;
  return details.video === null ? 0 : nominalHeight(details.video);
}

const convertsPicture = ({ conversion }: Plan) => (conversion?.picture?.height ?? null) !== null;

/** Sorts the best choice first: the larger picture on screen, then the one that is less work. */
export function comparePlans(
  a: { details: FileDetails; plan: Plan },
  b: { details: FileDetails; plan: Plan },
): number {
  return (
    shownHeight(b.details, b.plan) - shownHeight(a.details, a.plan) ||
    Number(convertsPicture(a.plan)) - Number(convertsPicture(b.plan)) ||
    compareQuality(a.details, b.details)
  );
}
