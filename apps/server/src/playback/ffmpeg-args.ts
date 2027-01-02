import type { SubtitleTrack, VideoTrack } from '../library-details/details.js';
import { INPUT_FILE, INPUT_LIMITS } from '../media-files/tool-input.js';
import type { Card } from './hardware.js';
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
/** With what `hardwareFailure` reads. */
const ERRORS_ONLY = ['-nostdin', '-v', 'error'];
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

/** Goes with DVDs, whose pictures have pixels that are not square. */
const SUBTITLES_LIKE_THE_PICTURE = ['dvb_subtitle', 'dvd_subtitle', 'xsub'];

/**
 * Draws subtitles that are pictures (issue #611). They were made for the whole
 * screen, and black bars may have been cut off the video since, so they are as
 * wide as the video and end where it ends.
 */
function withSubtitles(
  { track, subtitles }: { track: VideoTrack; subtitles: SubtitleTrack },
  filters: string,
  width: number,
  height: number,
  forEncoder: string,
): string {
  const video = `[0:${track.index}]`;
  const own = `[0:${subtitles.index}]`;
  const overlay = 'overlay=x=(W-w)/2:y=H-h:eof_action=pass:format=yuv420';
  const [ownWidth, ownHeight] = [track.width ?? 1920, track.height ?? 1080];
  if (SUBTITLES_LIKE_THE_PICTURE.includes(subtitles.codec ?? '')) {
    return `${own}scale=w=${ownWidth}:h=-2[s];${video}[s]${overlay}[p];[p]${filters},${forEncoder}[v]`;
  }
  const share = Math.min(1, width / ownWidth, height / ownHeight);
  const shownWidth = Math.max(2, Math.round((ownWidth * share) / 2) * 2);
  return (
    `${video}${filters}[p];${own}scale=w=${shownWidth}:h=-2[s];` +
    `[p][s]${overlay},${forEncoder}[v]`
  );
}

/**
 * Everything between reading and writing stays with the processor: bright
 * colors, interlaced pictures and subtitles then look the same with and without
 * a graphics card (issue #610).
 */
const PROCESSOR_ENCODER = [
  ...['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-crf', '22'],
];
/** With limits only, so that each driver finds a way to keep to them. */
const bitrate = (kilobits: number) => ['-b:v', `${Math.round(kilobits * 0.7)}k`];

const ENCODER: Record<Card['hardware'], (kilobits: number) => string[]> = {
  nvidia: () => [
    ...['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-profile:v', 'high'],
    ...['-rc', 'vbr', '-cq', '23', '-b:v', '0'],
    // Without it, a forced whole picture is none that a player can begin with.
    ...['-forced-idr', '1'],
  ],
  quick_sync: (kilobits) => [
    ...['-c:v', 'h264_qsv', '-preset', 'veryfast', '-profile:v', 'high', '-forced_idr', '1'],
    ...bitrate(kilobits),
  ],
  vaapi: (kilobits) => ['-c:v', 'h264_vaapi', '-profile:v', 'high', ...bitrate(kilobits)],
};

/** What the encoder takes, at the end of the filters. */
const FOR_ENCODER: Record<Card['hardware'], string> = {
  nvidia: 'format=yuv420p',
  quick_sync: 'format=nv12',
  // It takes only pictures that are on the card already.
  vaapi: 'format=nv12,hwupload',
};

/** Before the input as well, also when the processor reads the video. */
const DEVICE: Record<Card['hardware'], (device: string) => string[]> = {
  nvidia: () => [],
  quick_sync: (device) => [
    ...['-init_hw_device', `vaapi=card:${device}`, '-init_hw_device', 'qsv=sync@card'],
  ],
  vaapi: (device) => ['-init_hw_device', `vaapi=card:${device}`, '-filter_hw_device', 'card'],
};

/** Before the input. Most formats that the card cannot read are then left to the processor. */
const READS_WITH_VAAPI = ['-hwaccel', 'vaapi', '-hwaccel_device', 'card'];
const DECODER: Record<Card['hardware'], string[]> = {
  nvidia: ['-hwaccel', 'cuda'],
  quick_sync: READS_WITH_VAAPI,
  vaapi: READS_WITH_VAAPI,
};

function pictureArgs(
  track: VideoTrack,
  height: number,
  subtitles: SubtitleTrack | null,
  card: Card | null,
): string[] {
  const width = Math.round((height * 16) / 9);
  // Square pixels, which DVDs do not have, and never larger than it is.
  const share = `min(1,min(${width}/(iw*sar),${height}/ih))`;
  const even = (length: string) => `'max(2,round(${length}*${share}/2)*2)'`;
  const [, kilobits] = MAX_KILOBITS.find(([limit]) => height <= limit)!;
  const filters = [
    ...(track.interlaced ? ['bwdif'] : []),
    `scale=w=${even('iw*sar')}:h=${even('ih')}`,
    'setsar=1',
    ...toNormalColors(track),
    'format=yuv420p',
  ].join(',');
  const forEncoder = card === null ? 'format=yuv420p' : FOR_ENCODER[card.hardware];
  return [
    ...(subtitles === null
      ? ['-map', `0:${track.index}`, '-vf', `${filters},${forEncoder}`]
      : [
          ...['-filter_complex', withSubtitles({ track, subtitles }, filters, width, height, forEncoder)],
          ...['-map', '[v]'],
        ]),
    ...(card === null ? PROCESSOR_ENCODER : ENCODER[card.hardware](kilobits)),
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

function copiedSoundArgs(codec: string | null, keepsPicture: boolean): string[] {
  return [
    ...['-c:a', 'copy'],
    // MPEG-TS packs it in a way that MP4 does not know. Does nothing to any other.
    ...(codec === 'aac' ? ['-bsf:a', 'aac_adtstoasc'] : []),
    // Else it begins at the whole picture before, and a converted picture later.
    ...(keepsPicture ? [] : ['-copypriorss:a', '0']),
  ];
}

/** `card` only matters to a picture that is converted; null leaves it to the processor. */
export function conversionArgs(
  { picture, sound }: ConversionPlan,
  positionMs: number,
  card: Card | null = null,
): string[] {
  const keepsPicture = picture !== null && picture.height === null;
  const convertsPicture = picture !== null && picture.height !== null;
  return [
    ...(card === null ? QUIET : ERRORS_ONLY),
    ...INPUT_LIMITS,
    ...(convertsPicture && card?.device != null ? DEVICE[card.hardware](card.device) : []),
    ...(convertsPicture && card?.reads === true ? DECODER[card.hardware] : []),
    // A picture that is kept starts earlier than asked; the sound then has to as well.
    ...(keepsPicture ? ['-noaccurate_seek'] : []),
    ...['-ss', seconds(positionMs)],
    ...INPUT_FILE,
    ...(picture === null
      ? []
      : picture.height === null
        ? // Safari plays HEVC under this name only.
          [
            ...['-map', `0:${picture.track.index}`, '-c:v', 'copy'],
            ...(picture.track.codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
          ]
        : pictureArgs(picture.track, picture.height, picture.subtitles, card)),
    ...(sound === null ? [] : ['-map', `0:${sound.track.index}`]),
    ...(sound === null
      ? []
      : sound.convert
        ? soundArgs(sound.track.channels)
        : copiedSoundArgs(sound.track.codec, keepsPicture)),
    ...['-map_metadata', '-1', '-map_chapters', '-1'],
    ...['-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_list_size', '0'],
    ...['-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', INIT_FILE],
    ...['-hls_segment_filename', '%d.m4s'],
    // Under another name until it is complete.
    ...['-hls_flags', 'temp_file', PLAYLIST_FILE],
  ];
}

/**
 * Asks where `conversionArgs` would start with a picture that is kept: prints
 * the time of the first picture, and of all sound up to there. A limit for the
 * sound as well would end it before a picture that comes later.
 */
export function firstTimesArgs({ picture, sound }: ConversionPlan, positionMs: number): string[] {
  const tracks = [picture, sound].flatMap((kept) => (kept === null ? [] : [kept.track.index]));
  return [
    ...QUIET,
    ...INPUT_LIMITS,
    ...['-copyts', '-start_at_zero', '-noaccurate_seek', '-ss', seconds(positionMs)],
    ...INPUT_FILE,
    ...tracks.flatMap((index) => ['-map', `0:${index}`]),
    ...['-c', 'copy', '-frames:v', '1', '-f', 'framecrc', 'pipe:1'],
  ];
}

export interface FirstTimes {
  /** When the first picture is shown. */
  pictureMs: number;
  /** Where the stream begins: with the sound, when that comes first. */
  startMs: number;
}

/** Null when there was no picture. */
export function parseFirstTimes(output: string): FirstTimes | null {
  const units = new Map<string, number>();
  for (const [, track, over, under] of output.matchAll(/^#tb (\d+): (\d+)\/(\d+)$/gm)) {
    units.set(track!, (Number(over) * 1000) / Number(under));
  }
  let pictureMs: number | null = null;
  let startMs = Infinity;
  for (const [, track, decoded, shown] of output.matchAll(/^(\d+),\s*(-?\d+),\s*(-?\d+),/gm)) {
    const unit = units.get(track!) ?? NaN;
    if (track === '0') pictureMs ??= Math.round(Number(shown) * unit);
    // ffmpeg counts from when the first one is decoded, a little before it is shown.
    startMs = Math.min(startMs, Math.round(Number(decoded) * unit));
  }
  if (pictureMs === null || !Number.isSafeInteger(pictureMs) || !Number.isSafeInteger(startMs)) {
    return null;
  }
  return { pictureMs, startMs: Math.max(0, startMs) };
}

/**
 * Asks for the text of subtitles from a place on (issue #611), as ASS on its
 * output. What is on its standard error is for `timeOfPicture`.
 */
export function subtitleArgs(index: number, videoIndex: number, fromMs: number): string[] {
  return [
    ...QUIET,
    ...INPUT_LIMITS,
    ...['-copyts', '-start_at_zero', '-noaccurate_seek', '-ss', seconds(fromMs)],
    ...INPUT_FILE,
    ...['-map', `0:${index}`, '-c:s', 'ass', '-f', 'ass', 'pipe:1'],
    ...['-map', `0:${videoIndex}`, '-c:v', 'copy', '-f', 'framecrc', 'pipe:2'],
  ];
}

/** Reads one line after the other; for each picture, says when it comes. */
export function timeOfPicture(): (line: string) => number | null {
  let unit: number | null = null;
  return (line) => {
    const [, over, under] = /^#tb 0: (\d+)\/(\d+)$/.exec(line) ?? [];
    if (over !== undefined) unit = (Number(over) * 1000) / Number(under);
    const [, decoded] = /^0,\s*(-?\d+),/.exec(line) ?? [];
    return decoded === undefined || unit === null ? null : Number(decoded) * unit;
  };
}
