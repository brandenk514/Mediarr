import type { PlaybackFormat } from '@mediarr/shared';

/**
 * What this browser says it can play, in the server's terms (#606): the names
 * ffmpeg has for each codec, and the ones a browser knows them by.
 */

type Container = PlaybackFormat['container'];

const CONTAINERS: { container: Container; mimeType: string }[] = [
  { container: 'mp4', mimeType: 'video/mp4' },
  { container: 'webm', mimeType: 'video/webm' },
  { container: 'matroska', mimeType: 'video/x-matroska' },
  { container: 'mpegts', mimeType: 'video/mp2t' },
];

/** The one with the most bits first. */
const VIDEO_CODECS: { codec: string; bits: { depth: number; name: string }[] }[] = [
  { codec: 'h264', bits: [{ depth: 10, name: 'avc1.6E0028' }, { depth: 8, name: 'avc1.640028' }] },
  {
    codec: 'hevc',
    bits: [{ depth: 10, name: 'hvc1.2.4.L120.90' }, { depth: 8, name: 'hvc1.1.6.L120.90' }],
  },
  { codec: 'av1', bits: [{ depth: 10, name: 'av01.0.08M.10' }, { depth: 8, name: 'av01.0.08M.08' }] },
  { codec: 'vp9', bits: [{ depth: 10, name: 'vp09.02.40.10' }, { depth: 8, name: 'vp09.00.40.08' }] },
  { codec: 'vp8', bits: [{ depth: 8, name: 'vp8' }] },
];

const AUDIO_CODECS: { codec: string; name: string }[] = [
  { codec: 'aac', name: 'mp4a.40.2' },
  { codec: 'mp3', name: 'mp3' },
  { codec: 'ac3', name: 'ac-3' },
  { codec: 'eac3', name: 'ec-3' },
  { codec: 'opus', name: 'opus' },
  { codec: 'vorbis', name: 'vorbis' },
  { codec: 'flac', name: 'flac' },
  { codec: 'alac', name: 'alac' },
];

type Codecs = Pick<PlaybackFormat, 'video' | 'audio'>;

function codecsOf(mimeType: string, plays: (type: string) => boolean): Codecs | null {
  const playsCodec = (codec: string) => plays(`${mimeType}; codecs="${codec}"`);
  const video = VIDEO_CODECS.flatMap(({ codec, bits }) => {
    const best = bits.find(({ name }) => playsCodec(name));
    return best === undefined ? [] : [{ codec, maxBitDepth: best.depth }];
  });
  if (video.length === 0) return null;
  const audio = AUDIO_CODECS.filter(({ name }) => playsCodec(name)).map(({ codec }) => codec);
  return { video, audio };
}

/** In MP4, by a question of the browser's own. */
export const playableCodecs = (plays: (type: string) => boolean) => codecsOf('video/mp4', plays);

export function playableVideoFormats(
  video: Pick<HTMLMediaElement, 'canPlayType'> = document.createElement('video'),
): PlaybackFormat[] {
  return CONTAINERS.flatMap(({ container, mimeType }) => {
    const codecs = codecsOf(mimeType, (type) => video.canPlayType(type) !== '');
    return codecs === null ? [] : [{ container, ...codecs }];
  });
}

/** Files with nothing but sound. Those whose type says it all need no codec. */
const AUDIO_CONTAINERS: { container: Container; mimeType: string; codecs: string[] | null }[] = [
  { container: 'mp4', mimeType: 'audio/mp4', codecs: ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'flac', 'alac'] },
  { container: 'webm', mimeType: 'audio/webm', codecs: ['opus', 'vorbis'] },
  { container: 'ogg', mimeType: 'audio/ogg', codecs: ['opus', 'vorbis', 'flac'] },
  { container: 'mp3', mimeType: 'audio/mpeg', codecs: null },
  { container: 'flac', mimeType: 'audio/flac', codecs: null },
  { container: 'aac', mimeType: 'audio/aac', codecs: null },
];
/** What ffmpeg calls the plain samples in a WAV file, which are format 1 of that. */
const WAV_CODECS = ['pcm_u8', 'pcm_s16le', 'pcm_s24le'];

/** For music (#613). */
export function playableAudioFormats(
  audio: Pick<HTMLMediaElement, 'canPlayType'> = document.createElement('audio'),
): PlaybackFormat[] {
  const plays = (type: string) => audio.canPlayType(type) !== '';
  const formats = AUDIO_CONTAINERS.flatMap(({ container, mimeType, codecs }) => {
    // Such a file holds the codec of the same name.
    const playable =
      codecs === null
        ? [container].filter(() => plays(mimeType))
        : AUDIO_CODECS.filter(
            ({ codec, name }) =>
              codecs.includes(codec) && plays(`${mimeType}; codecs="${name}"`),
          ).map(({ codec }) => codec);
    return playable.length === 0 ? [] : [{ container, video: [], audio: playable }];
  });
  return plays('audio/wav; codecs="1"')
    ? [...formats, { container: 'wav' as const, video: [], audio: WAV_CODECS }]
    : formats;
}
