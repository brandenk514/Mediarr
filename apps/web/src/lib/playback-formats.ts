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

export function playableVideoFormats(
  video: Pick<HTMLVideoElement, 'canPlayType'> = document.createElement('video'),
): PlaybackFormat[] {
  return CONTAINERS.flatMap(({ container, mimeType }) => {
    const plays = (codec: string) => video.canPlayType(`${mimeType}; codecs="${codec}"`) !== '';
    const videoCodecs = VIDEO_CODECS.flatMap(({ codec, bits }) => {
      const best = bits.find(({ name }) => plays(name));
      return best === undefined ? [] : [{ codec, maxBitDepth: best.depth }];
    });
    if (videoCodecs.length === 0) return [];
    const audio = AUDIO_CODECS.filter(({ name }) => plays(name)).map(({ codec }) => codec);
    return [{ container, video: videoCodecs, audio }];
  });
}
