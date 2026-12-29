import type { VideoTrack } from '../library-details/details.js';
import { INPUT_FILE, INPUT_LIMITS } from '../media-files/tool-input.js';
import type { ConversionPlan } from './plan.js';

/** What to tell ffmpeg (issue #609). It runs inside the folder that it writes to. */

export const PLAYLIST_FILE = 'index.m3u8';
export const INIT_FILE = 'init.mp4';
export const segmentFile = (number: number) => `${number}.m4s`;

/** A picture that is not converted can only be cut where one starts, so later. */
const SEGMENT_SECONDS = 4;

/** Up to so many kilobits a second for each height; still pictures need far less. */
const MAX_KILOBITS: [height: number, kilobits: number][] = [
  [480, 1_800],
  [720, 4_500],
  [1080, 9_000],
  [1440, 16_000],
  [Infinity, 28_000],
];

const QUIET = ['-nostdin', '-v', 'quiet'];
const seconds = (ms: number) => (ms / 1000).toFixed(3);

/** Brings bright HDR colors into the range of normal screens. */
function toNormalColors({ hdr, dolbyVision }: VideoTrack): string[] {
  const kind = hdr === 'dolby_vision' ? dolbyVision?.fallback : hdr;
  if (kind !== 'hdr10' && kind !== 'hlg') return [];
  const transfer = kind === 'hdr10' ? 'smpte2084' : 'arib-std-b67';
  return [
    // Said explicitly, because many files leave a part of it out.
    `zscale=tin=${transfer}:min=bt2020nc:pin=bt2020:rin=tv:t=linear:npl=100`,
    'format=gbrpf32le',
    'zscale=p=bt709',
    'tonemap=hable:desat=0',
    'zscale=t=bt709:m=bt709:r=tv',
  ];
}

function pictureArgs(track: VideoTrack, height: number): string[] {
  const width = Math.round((height * 16) / 9);
  const [, kilobits] = MAX_KILOBITS.find(([limit]) => height <= limit)!;
  const filters = [
    ...(track.interlaced ? ['bwdif'] : []),
    // Never larger than it is, and with square pixels, which DVDs do not have.
    `scale=w='min(iw*sar,${width})':h='min(ih,${height})'` +
      ':force_original_aspect_ratio=decrease:force_divisible_by=2',
    'setsar=1',
    ...toNormalColors(track),
    'format=yuv420p',
  ];
  return [
    ...['-vf', filters.join(',')],
    ...['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-crf', '22'],
    ...['-maxrate', `${kilobits}k`, '-bufsize', `${kilobits * 2}k`],
    // A segment can only begin with a whole picture.
    ...['-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`],
  ];
}

function soundArgs(channels: number | null): string[] {
  // 5.1 is the most that every browser takes. Told apart by name, because
  // ffmpeg has a second 5.1 that browsers refuse.
  const [layout, kilobits] =
    channels === 1 ? ['mono', 96] : (channels ?? 2) < 6 ? ['stereo', 192] : ['5.1', 384];
  return [
    ...['-af', `aformat=channel_layouts=${layout}:sample_rates=48000`],
    ...['-c:a', 'aac', '-b:a', `${kilobits}k`],
  ];
}

export function conversionArgs({ picture, sound }: ConversionPlan, positionMs: number): string[] {
  const keepsPicture = picture !== null && picture.height === null;
  return [
    ...QUIET,
    ...INPUT_LIMITS,
    // A picture that is kept starts earlier than asked; the sound then has to as well.
    ...(keepsPicture ? ['-noaccurate_seek'] : []),
    ...['-ss', seconds(positionMs)],
    ...INPUT_FILE,
    ...(picture === null ? [] : ['-map', `0:${picture.track.index}`]),
    ...(sound === null ? [] : ['-map', `0:${sound.track.index}`]),
    ...['-map_metadata', '-1', '-map_chapters', '-1'],
    ...(picture === null
      ? []
      : picture.height === null
        ? // Safari plays HEVC under this name only.
          ['-c:v', 'copy', ...(picture.track.codec === 'hevc' ? ['-tag:v', 'hvc1'] : [])]
        : pictureArgs(picture.track, picture.height)),
    ...(sound === null
      ? []
      : sound.convert
        ? soundArgs(sound.track.channels)
        : ['-c:a', 'copy']),
    ...['-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_list_size', '0'],
    ...['-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', INIT_FILE],
    ...['-hls_segment_filename', '%d.m4s'],
    // Under another name until it is complete.
    ...['-hls_flags', 'temp_file', PLAYLIST_FILE],
  ];
}

/** Asks for the first picture that `conversionArgs` would start with, and prints its time. */
export function firstPictureArgs(track: VideoTrack, positionMs: number): string[] {
  return [
    ...QUIET,
    ...INPUT_LIMITS,
    ...['-copyts', '-start_at_zero', '-noaccurate_seek', '-ss', seconds(positionMs)],
    ...INPUT_FILE,
    ...['-map', `0:${track.index}`, '-c', 'copy', '-frames:v', '1', '-f', 'framecrc', 'pipe:1'],
  ];
}

/** Null when there was no picture. */
export function parseFirstPicture(output: string): number | null {
  const base = /^#tb 0: (\d+)\/(\d+)$/m.exec(output);
  const time = /^0,\s*-?\d+,\s*(-?\d+),/m.exec(output);
  if (base === null || time === null) return null;
  const ms = Math.round((Number(time[1]) * Number(base[1]) * 1000) / Number(base[2]));
  return Number.isSafeInteger(ms) ? Math.max(0, ms) : null;
}
