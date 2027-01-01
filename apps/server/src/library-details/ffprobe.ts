import { z } from 'zod';
import type { LibraryFileReadError } from '@mediarr/shared';
import { INPUT_FILE, INPUT_LIMITS } from '../media-files/tool-input.js';
import { runTool, type ToolResult } from '../media-files/run-tool.js';
import type {
  AudioTags,
  AudioTrack,
  FileChapter,
  FileDetails,
  OverdriveMarker,
  SubtitleTrack,
  VideoTrack,
} from './details.js';

/**
 * Raise it when more is read from a file, or something is read differently:
 * the background job then reads every file again.
 */
export const READER_VERSION = 2;

/** It reads the headers only, which takes well under a second on a disk that is awake. */
const TIMEOUT_MS = 30_000;
/** Far more than any real file needs; lyrics and a thousand tracks fit. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_LENGTH = 500;
/** A synopsis runs longer than a title: the description tag carries the publisher's copy (#405). */
const MAX_DESCRIPTION_LENGTH = 10_000;
/** More chapters than this in one file are a damaged chapter table, not an audiobook (#405). */
const MAX_CHAPTERS = 1000;
/** A real book's markers fit in a few KB; the scan reads at most this much of a damaged value (#405). */
const MAX_MARKER_XML_LENGTH = 64 * 1024;
/** Postgres' largest integer: 24 days. */
export const MAX_DURATION_MS = 2_147_483_647;

const ENTRIES = [
  'error=code',
  'format=format_name,duration,bit_rate',
  'format_tags',
  'stream=index,codec_type,codec_name,profile,level,width,height,pix_fmt,bits_per_raw_sample,' +
    'avg_frame_rate,r_frame_rate,field_order,color_transfer,channels,channel_layout,sample_rate,bit_rate',
  'stream_disposition=default,forced,hearing_impaired,visual_impaired,comment,attached_pic',
  'stream_tags',
  'stream_side_data=side_data_type,dv_profile,dv_bl_signal_compatibility_id',
  // The file's embedded chapters, whole: their times sit in `time_base`
  // units that differ per container (#405).
  'chapters',
].join(':');

const ARGS = [
  ...['-v', 'quiet'],
  ...INPUT_LIMITS,
  ...['-show_entries', ENTRIES],
  ...['-of', 'json=compact=1'],
  ...INPUT_FILE,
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

// A chapter entry of the `chapters` section: its times in `time_base`
// units (`start`, `end`) and in seconds (`start_time`, `end_time`), and
// its name under `tags` (#405).
const CHAPTER = z.object({
  start: NUMBER,
  end: NUMBER,
  start_time: NUMBER,
  end_time: NUMBER,
  time_base: TEXT,
  tags: TAGS,
});

const OUTPUT = z.object({
  error: z.object({ code: z.number() }).optional(),
  streams: z.array(STREAM).default([]),
  chapters: z.array(CHAPTER).default([]),
  format: z
    .object({ format_name: z.string(), duration: NUMBER, bit_rate: NUMBER, tags: TAGS })
    .optional(),
});

/** Cut to a sane length, by characters: half a character cannot be stored. */
function text(value: string | undefined, maxLength: number = MAX_TEXT_LENGTH): string | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') return null;
  return trimmed.length <= maxLength
    ? trimmed
    : [...trimmed.slice(0, maxLength * 2)].slice(0, maxLength).join('');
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
  // The synopsis at its own, longer cap (#405): the description tag, or
  // the comment behind it, the way audiobookshelf reads them.
  const firstLong = (...keys: string[]) => {
    for (const key of keys) {
      const value = text(tags.get(key), MAX_DESCRIPTION_LENGTH);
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
    // The audiobook tags (#405), under the names audiobookshelf's prober
    // reads them under: the ID3 frame aliases included, because old files
    // carry those.
    subtitle: first('subtitle', 'tit3', 'tt3'),
    composer: first('composer', 'tcom', 'tcm'),
    publisher: first('publisher', 'tpub', 'tpb'),
    description: firstLong('description', 'desc', 'comment', 'comm', 'com'),
    language: first('language', 'lang'),
    isbn: first('isbn'),
    asin: first('asin', 'audibleasin'),
    series: first('series', 'show', 'mvnm'),
    seriesPart: first('seriespart', 'episodeid', 'mvin', 'part'),
    // TIT1 arrives as `grouping` from an MP3 and as `tit1` from an M4B —
    // ffmpeg maps the frame in one container and leaves the atom's name
    // in the other (#405).
    grouping: first('grouping', 'tit1', 'grp1'),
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

/**
 * The `time_base` "1/44100" to the units a second holds: in an M4B the
 * chapter times count audio samples, so the denominator is the sample
 * rate (#405). A missing or damaged time base leaves the counts as the
 * seconds audiobookshelf's prober assumes they are.
 */
function timeBasePer(timeBase: string | undefined): number {
  const [, under] = (timeBase ?? '').split('/');
  const per = Number(under);
  return Number.isFinite(per) && per > 0 ? per : 1;
}

/**
 * A chapter's time to milliseconds: the second-valued `start_time` and
 * `end_time` are preferred, and the raw counts fall back on them, divided
 * by the time base — the order audiobookshelf's prober reads them in
 * (#405). Null when neither says a time.
 */
function chapterTimeMs(seconds: number | undefined, raw: number | undefined, per: number): number | null {
  if (seconds !== undefined && Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  if (raw !== undefined && Number.isFinite(raw) && raw >= 0) {
    return Math.round((raw / per) * 1000);
  }
  return null;
}

/**
 * The file's embedded chapters (#405), at times relative to the file and
 * sorted by their start; null when the file carries none. A chapter with
 * no usable start, or past the length cap, is out: a damaged chapter
 * table must not store nonsense times, and an end that is missing or
 * behind its start stays null for the scan to fill.
 */
function embeddedChapters(entries: z.infer<typeof CHAPTER>[]): FileChapter[] | null {
  const chapters: FileChapter[] = [];
  for (const entry of entries) {
    const per = timeBasePer(entry.time_base);
    const startMs = chapterTimeMs(entry.start_time, entry.start, per);
    if (startMs === null || startMs > MAX_DURATION_MS) continue;
    const endMs = chapterTimeMs(entry.end_time, entry.end, per);
    chapters.push({
      startMs,
      endMs: endMs !== null && endMs >= startMs && endMs <= MAX_DURATION_MS ? endMs : null,
      title: text(entry.tags.title),
    });
    if (chapters.length >= MAX_CHAPTERS) break;
  }
  chapters.sort((a, b) => a.startMs - b.startMs);
  return chapters.length > 0 ? chapters : null;
}

/**
 * The numeric character references and the five XML entities decode,
 * &amp; last: "&amp;lt;" is the literal "&lt;" text, never "<" — the
 * sidecar readers' rule (#643), in the posture of their scans: no DTD
 * machinery, so no external entity is ever resolved.
 */
function decodeTagText(value: string): string {
  return value
    .replaceAll(/&#x([0-9a-fA-F]{1,6});/g, (_all, hex: string) => codePoint(parseInt(hex, 16)))
    .replaceAll(/&#(\d{1,7});/g, (_all, decimal: string) => codePoint(Number(decimal)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
    .trim();
}

function codePoint(value: number): string {
  // Zero is no character — a NUL is the byte sequence Postgres text
  // rejects — and the surrogate range is no character either, the rule
  // the OPF reader's decoder runs behind (#405 review).
  if (
    !Number.isInteger(value) ||
    value < 1 ||
    value > 0x10ffff ||
    (value >= 0xd800 && value <= 0xdfff)
  ) {
    return '';
  }
  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}

/** Whether a `<tag` stands at `at`, whatever its case, with no longer name behind it. */
function isTagAt(text: string, at: number, tag: string): boolean {
  if (text.slice(at, at + 1) !== '<') return false;
  if (text.slice(at + 1, at + 1 + tag.length).toLowerCase() !== tag) return false;
  const after = text.slice(at + 1 + tag.length, at + 2 + tag.length);
  return after === '' || !/[A-Za-z0-9]/.test(after);
}

/** Whether a `</tag` closes one at `at`. */
function isCloseTagAt(text: string, at: number, tag: string): boolean {
  if (text.slice(at, at + 2) !== '</') return false;
  if (text.slice(at + 2, at + 2 + tag.length).toLowerCase() !== tag) return false;
  const after = text.slice(at + 2 + tag.length, at + 3 + tag.length);
  return after === '' || !/[A-Za-z0-9]/.test(after);
}

/** The position after the `>` that ends the tag standing at `at`; the text's end when it never closes. */
function skipTag(text: string, at: number): number {
  const end = text.indexOf('>', at);
  return end === -1 ? text.length : end + 1;
}

/**
 * A marker's time to milliseconds: "0:15:51.000" and "15:51.000" both
 * parse, counting from hours down to seconds, as the markers write them.
 * An empty or negative part is damage, and says no time.
 */
function markerTimeMs(time: string): number | null {
  const parts = time.trim().split(':');
  if (parts.length === 0 || parts.length > 3) return null;
  // Counting from hours down to seconds, as the markers write them; the
  // parts a marker leaves out count as zero.
  const padded = parts.length === 3 ? parts : parts.length === 2 ? ['0', ...parts] : ['0', '0', ...parts];
  const [hour = '', minute = '', second = ''] = padded;
  let ms = 0;
  for (const [value, unit] of [
    [hour, 3_600_000],
    [minute, 60_000],
    [second, 1000],
  ] as const) {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const number = Number(trimmed);
    if (!Number.isFinite(number) || number < 0) return null;
    ms += number * unit;
  }
  // A time past the widest integer the chapter columns hold is damage,
  // and says no time, the way an empty or negative part does (#405
  // review): the marker is out, and the book keeps its embedded chapters.
  return ms > MAX_DURATION_MS ? null : ms;
}

/**
 * The OverDrive media markers a file's tags carry (#405): the XML every
 * track of an OverDrive book repeats, naming each chapter and its place
 * in that track. The scan runs over the capped value once, tag by tag —
 * the sidecar readers' posture (#640's lesson) — and stores a marker at
 * its `</Marker>` when its time parses; one whose time does not is out.
 * Null when the tag is absent or holds no marker element at all: a value
 * that says nothing readable leaves the book to its embedded chapters,
 * the way audiobookshelf's XML parse failure does.
 */
function overdriveMarkers(formatTags: Map<string, string>): OverdriveMarker[] | null {
  const raw = formatTags.get('overdrivemediamarkers');
  if (raw === undefined) return null;
  const xml = raw.length > MAX_MARKER_XML_LENGTH ? raw.slice(0, MAX_MARKER_XML_LENGTH) : raw;
  const markers: OverdriveMarker[] = [];
  let sawMarker = false;
  let name: string | null = null;
  let time: string | null = null;
  let collecting: 'name' | 'time' | null = null;
  let collectStart = 0;
  let position = 0;
  while (position < xml.length && markers.length < MAX_CHAPTERS) {
    const at = xml.indexOf('<', position);
    if (at === -1) break;
    if (isTagAt(xml, at, 'marker') || isCloseTagAt(xml, at, 'marker')) {
      sawMarker = true;
      if (isCloseTagAt(xml, at, 'marker')) {
        const timeMs = time === null ? null : markerTimeMs(time);
        if (timeMs !== null) markers.push({ title: decodeTagText(name ?? ''), timeMs });
        name = null;
        time = null;
      } else {
        name = null;
        time = null;
      }
      position = skipTag(xml, at);
      continue;
    }
    if (collecting === null && (isTagAt(xml, at, 'name') || isTagAt(xml, at, 'time'))) {
      collecting = isTagAt(xml, at, 'name') ? 'name' : 'time';
      collectStart = skipTag(xml, at);
      position = collectStart;
      continue;
    }
    if (collecting !== null && isCloseTagAt(xml, at, collecting)) {
      const value = xml.slice(collectStart, at);
      if (collecting === 'name') name = value;
      else time = value;
      collecting = null;
    }
    position = at + 1;
  }
  return sawMarker ? markers : null;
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
      chapters: embeddedChapters(output.chapters),
      // The media markers ride with the file, not with its tracks, and
      // only an audio file carries them (#405).
      overdriveMarkers: video === undefined ? overdriveMarkers(normalizeKeys(format.tags)) : null,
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
