import { z } from 'zod';
import type { LibraryFileReadError } from '@mediarr/shared';
import { runTool, type ToolResult } from '../media-files/run-tool.js';
import type { AudioTags, AudioTrack, FileDetails, SubtitleTrack, VideoTrack } from './details.js';

/**
 * Raise it when more is read from a file, or something is read differently:
 * the background job then reads every file again.
 */
export const READER_VERSION = 1;

/** It reads the headers only, which takes well under a second on a disk that is awake. */
const TIMEOUT_MS = 30_000;
/** Far more than any real file needs; lyrics and a thousand tracks fit. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_LENGTH = 500;
/** Postgres' largest integer: 24 days. */
const MAX_DURATION_MS = 2_147_483_647;

/**
 * The only formats ffprobe may open. Playlists, such as HLS, DASH and concat,
 * are left out: they name further files and addresses to open.
 */
const FORMATS = [
  // Video
  'matroska',
  'mov',
  'avi',
  'mpegts',
  'mpeg',
  'mpegvideo',
  'm4v',
  'h264',
  'hevc',
  'asf',
  'flv',
  'rm',
  'ogg',
  // Audio
  'mp3',
  'flac',
  'aac',
  'ac3',
  'wav',
  'w64',
  'aiff',
  'caf',
  'ape',
  'wv',
  'mpc',
  'mpc8',
  'tta',
  'tak',
  'dsf',
  'iff',
];

const ENTRIES = [
  'error=code',
  'format=format_name,duration,bit_rate',
  'format_tags',
  'stream=index,codec_type,codec_name,profile,level,width,height,pix_fmt,bits_per_raw_sample,' +
    'avg_frame_rate,r_frame_rate,field_order,color_transfer,channels,channel_layout,sample_rate,bit_rate',
  'stream_disposition=default,forced,hearing_impaired,visual_impaired,comment,attached_pic',
  'stream_tags',
  'stream_side_data=side_data_type,dv_profile,dv_bl_signal_compatibility_id',
].join(':');

/**
 * The file is handed over open, as descriptor 3, and `fd` is the only protocol
 * allowed. So whatever the file holds, ffprobe opens no other file and no
 * address, and the file's name never becomes an argument.
 */
const ARGS = [
  ...['-v', 'quiet'],
  ...['-protocol_whitelist', 'fd'],
  ...['-format_whitelist', FORMATS.join(',')],
  ...['-show_entries', ENTRIES],
  ...['-of', 'json=compact=1'],
  ...['-fd', '3'],
  ...['-i', 'fd:'],
];

/** AVERROR(EIO). */
const IO_ERROR = -5;

// ffprobe writes most numbers as text, and leaves out what it does not know.
const TEXT = z.string().optional().catch(undefined);
const NUMBER = z.coerce.number().finite().optional().catch(undefined);
const FLAG = z.literal(1).optional().catch(undefined);
const TAGS = z.record(z.string(), z.string()).catch({}).default({});
const NO_DISPOSITION = {};

const STREAM = z.object({
  index: z.number().int(),
  codec_type: TEXT,
  codec_name: TEXT,
  profile: TEXT,
  level: NUMBER,
  width: NUMBER,
  height: NUMBER,
  pix_fmt: TEXT,
  bits_per_raw_sample: NUMBER,
  avg_frame_rate: TEXT,
  r_frame_rate: TEXT,
  field_order: TEXT,
  color_transfer: TEXT,
  channels: NUMBER,
  channel_layout: TEXT,
  sample_rate: NUMBER,
  bit_rate: NUMBER,
  disposition: z
    .object({
      default: FLAG,
      forced: FLAG,
      hearing_impaired: FLAG,
      visual_impaired: FLAG,
      comment: FLAG,
      attached_pic: FLAG,
    })
    .default(NO_DISPOSITION),
  tags: TAGS,
  side_data_list: z
    .array(
      z.object({
        side_data_type: TEXT,
        dv_profile: NUMBER,
        dv_bl_signal_compatibility_id: NUMBER,
      }),
    )
    .default([]),
});
type Stream = z.infer<typeof STREAM>;

const OUTPUT = z.object({
  error: z.object({ code: z.number() }).optional(),
  streams: z.array(STREAM).default([]),
  format: z
    .object({ format_name: z.string(), duration: NUMBER, bit_rate: NUMBER, tags: TAGS })
    .optional(),
});

/** Cut to a sane length, by characters: half a character cannot be stored. */
function text(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') return null;
  return trimmed.length <= MAX_TEXT_LENGTH
    ? trimmed
    : [...trimmed.slice(0, MAX_TEXT_LENGTH * 2)].slice(0, MAX_TEXT_LENGTH).join('');
}

/** A whole number above zero, or null: ffprobe also writes 0 and -99 for unknown. */
function count(value: number | undefined): number | null {
  const rounded = Math.round(value ?? 0);
  return rounded > 0 && Number.isSafeInteger(rounded) ? rounded : null;
}

/** `24000/1001` to 23.976. */
function frameRate(...fractions: Array<string | undefined>): number | null {
  for (const fraction of fractions) {
    const [over = 0, under = 1] = (fraction ?? '').split('/').map(Number);
    const rate = over / under;
    if (Number.isFinite(rate) && rate > 0) return Math.round(rate * 1000) / 1000;
  }
  return null;
}

function bitDepth({ bits_per_raw_sample: bits, pix_fmt: format }: Stream): number | null {
  // Such as yuv420p10le and p010le.
  const inName = format === undefined ? null : /(?:p|gray|p0)(9|10|12|14|16)(?:le|be)$/.exec(format);
  if (inName) return Number(inName[1]);
  return count(bits) ?? (format === undefined ? null : 8);
}

/**
 * What the picture is without Dolby Vision's own data, by the number the file
 * gives: https://professionalsupport.dolby.com, "Dolby Vision profiles and levels".
 */
const DOLBY_VISION_FALLBACKS = new Map<number | undefined, 'hdr10' | 'hlg' | 'sdr'>([
  [1, 'hdr10'],
  [2, 'sdr'],
  [4, 'hlg'],
  // Ultra HD Blu-ray.
  [6, 'hdr10'],
]);

function videoTrack(stream: Stream): VideoTrack {
  const dolby = stream.side_data_list.find(
    ({ side_data_type: type }) => type === 'DOVI configuration record',
  );
  let hdr: VideoTrack['hdr'] = null;
  if (dolby !== undefined) hdr = 'dolby_vision';
  else if (stream.color_transfer === 'smpte2084') hdr = 'hdr10';
  else if (stream.color_transfer === 'arib-std-b67') hdr = 'hlg';
  return {
    index: stream.index,
    codec: text(stream.codec_name),
    profile: text(stream.profile),
    level: count(stream.level),
    width: count(stream.width),
    height: count(stream.height),
    pixelFormat: text(stream.pix_fmt),
    bitDepth: bitDepth(stream),
    frameRate: frameRate(stream.avg_frame_rate, stream.r_frame_rate),
    interlaced: ['tt', 'bb', 'tb', 'bt'].includes(stream.field_order ?? ''),
    hdr,
    dolbyVision:
      dolby === undefined
        ? null
        : {
            profile: count(dolby.dv_profile),
            fallback: DOLBY_VISION_FALLBACKS.get(dolby.dv_bl_signal_compatibility_id) ?? null,
          },
  };
}

function namedTrack(stream: Stream) {
  const tags = normalizeKeys(stream.tags);
  const language = text(tags.get('language'))?.toLowerCase() ?? null;
  return {
    index: stream.index,
    codec: text(stream.codec_name),
    language: language === 'und' ? null : language,
    name: text(tags.get('title')),
    default: stream.disposition.default === 1,
    commentary: stream.disposition.comment === 1,
  };
}

function audioTrack(stream: Stream): AudioTrack {
  return {
    ...namedTrack(stream),
    profile: text(stream.profile),
    channels: count(stream.channels),
    channelLayout: text(stream.channel_layout),
    sampleRate: count(stream.sample_rate),
    bitRate: count(stream.bit_rate),
    audioDescription: stream.disposition.visual_impaired === 1,
  };
}

function subtitleTrack(stream: Stream): SubtitleTrack {
  return {
    ...namedTrack(stream),
    forced: stream.disposition.forced === 1,
    hearingImpaired: stream.disposition.hearing_impaired === 1,
  };
}

/** `MusicBrainz Album Id`, `MUSICBRAINZ_ALBUMID` and `MusicBrainz/Album Id` are one tag. */
function normalizeKeys(tags: Record<string, string>): Map<string, string> {
  return new Map(
    Object.entries(tags).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ''), value]),
  );
}

const POSITION = /^\d{1,4}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `3/12` to 3 and 12. A side of a record, such as `A1`, is no number. */
function position(value: string | undefined, total: string | undefined) {
  const [number = '', of = total ?? ''] = (value ?? '').split('/').map((part) => part.trim());
  const parse = (part: string) => (POSITION.test(part) ? count(Number(part)) : null);
  return { number: parse(number), total: parse(of.trim()) };
}

/** Several ids are joined in one value, with a separator that depends on the format. */
function ids(value: string | undefined): string[] {
  const parts = (value ?? '').toLowerCase().split(/[^0-9a-f-]/);
  return [...new Set(parts.filter((part) => UUID.test(part)))].slice(0, 100);
}

function audioTags(tags: Map<string, string>, hasPicture: boolean): AudioTags {
  const first = (...keys: string[]) => {
    for (const key of keys) {
      const value = text(tags.get(key));
      if (value !== null) return value;
    }
    return null;
  };
  const id = (key: string) => ids(tags.get(key))[0] ?? null;
  const track = position(
    tags.get('track') ?? tags.get('tracknumber'),
    tags.get('tracktotal') ?? tags.get('totaltracks'),
  );
  const disc = position(
    tags.get('disc') ?? tags.get('discnumber'),
    tags.get('disctotal') ?? tags.get('totaldiscs'),
  );
  return {
    title: first('title'),
    artist: first('artist'),
    album: first('album'),
    albumArtist: first('albumartist'),
    genre: first('genre'),
    date: first('date', 'year'),
    originalDate: first('originaldate', 'tdor', 'originalyear'),
    track: track.number,
    trackTotal: track.total,
    disc: disc.number,
    discTotal: disc.total,
    compilation: ['1', 'true', 'yes'].includes(
      (tags.get('compilation') ?? tags.get('tcmp') ?? '').trim().toLowerCase(),
    ),
    hasPicture,
    musicBrainz: {
      // Picard's `TRACKID` is the recording; the track of a release has its own.
      recording: id('musicbrainztrackid'),
      releaseTrack: id('musicbrainzreleasetrackid'),
      release: id('musicbrainzalbumid'),
      releaseGroup: id('musicbrainzreleasegroupid'),
      artists: ids(tags.get('musicbrainzartistid')),
      albumArtists: ids(tags.get('musicbrainzalbumartistid')),
    },
  };
}

function containerName(formatName: string): string {
  // ffmpeg lists every name of a format, such as `mov,mp4,m4a,3gp,3g2,mj2`.
  const [name = formatName] = formatName.split(',');
  return name === 'mov' ? 'mp4' : name;
}

export type ProbeResult = { details: FileDetails } | { error: LibraryFileReadError };

/** Reads what ffprobe answered. */
export function parseProbe(json: string): ProbeResult {
  let output: z.infer<typeof OUTPUT>;
  try {
    output = OUTPUT.parse(JSON.parse(json));
  } catch {
    return { error: 'reader_failed' };
  }
  const { error, streams, format } = output;
  if (error !== undefined) {
    return { error: error.code === IO_ERROR ? 'read_failed' : 'not_recognized' };
  }
  if (format === undefined) return { error: 'reader_failed' };

  const isPicture = ({ disposition }: Stream) => disposition.attached_pic === 1;
  const ofType = (type: string) =>
    streams.filter((stream) => stream.codec_type === type && !isPicture(stream));
  const [video] = ofType('video');
  const audio = ofType('audio');
  if (video === undefined && audio.length === 0) return { error: 'no_tracks' };
  const durationMs = count((format.duration ?? 0) * 1000);
  return {
    details: {
      container: containerName(format.format_name),
      durationMs: durationMs !== null && durationMs <= MAX_DURATION_MS ? durationMs : null,
      bitRate: count(format.bit_rate),
      video: video === undefined ? null : videoTrack(video),
      audio: audio.map((stream) => ({
        ...audioTrack(stream),
        // In a file without video, the title is that of the song: see `tags`.
        ...(video === undefined ? { name: null } : {}),
      })),
      subtitles: ofType('subtitle').map(subtitleTrack),
      tags:
        video === undefined
          ? audioTags(
              // Ogg keeps the tags with the track, not with the file.
              normalizeKeys({ ...audio[0]?.tags, ...format.tags }),
              streams.some(isPicture),
            )
          : null,
    },
  };
}

/** `stuck`: the disk does not answer, so nothing is known about the file. */
export type Probe = (
  fd: number,
  options: { background: boolean; signal?: AbortSignal },
) => Promise<ProbeResult | 'stuck'>;

const FAILURES: Record<
  Exclude<ToolResult['end'], 'exited' | 'stuck'>,
  LibraryFileReadError
> = {
  crashed: 'reader_failed',
  timed_out: 'timed_out',
  too_much_output: 'reader_failed',
};

export function createProbe({
  command = 'ffprobe',
  timeoutMs = TIMEOUT_MS,
}: { command?: string; timeoutMs?: number } = {}): Probe {
  return async (fd, options) => {
    const { end, stdout } = await runTool({
      command,
      args: ARGS,
      inputFd: fd,
      timeoutMs,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      ...options,
    });
    if (end === 'stuck') return end;
    if (end !== 'exited') return { error: FAILURES[end] }; // eslint-disable-line security/detect-object-injection -- one of our own three names
    return parseProbe(stdout);
  };
}
