import { describe, expect, it } from 'vitest';
import type { PlaybackFormat } from '@mediarr/shared';
import type { AudioTrack, FileDetails, VideoTrack } from '../library-details/details.js';
import { canPlay, compareQuality, contentType, playbackContainer } from './formats.js';

const VIDEO: VideoTrack = {
  ...{ index: 0, codec: 'h264', profile: 'High', level: 40, width: 1920, height: 1080 },
  ...{ pixelFormat: 'yuv420p', bitDepth: 8, frameRate: 24, interlaced: false },
  ...{ hdr: null, dolbyVision: null },
};
const AUDIO: AudioTrack = {
  ...{ index: 1, codec: 'aac', profile: 'LC', language: 'eng', name: null, default: false },
  ...{ commentary: false, channels: 2, channelLayout: 'stereo', sampleRate: 48000 },
  ...{ bitRate: null, audioDescription: false },
};
function details(more: Partial<FileDetails> = {}): FileDetails {
  return {
    ...{ container: 'mp4', durationMs: 1000, bitRate: 1000, video: VIDEO, audio: [AUDIO] },
    ...{ subtitles: [], tags: null, chapters: null, overdriveMarkers: null },
    ...more,
  };
}
const FORMATS: PlaybackFormat[] = [
  {
    container: 'mp4',
    video: [
      { codec: 'h264', maxBitDepth: 8 },
      { codec: 'hevc', maxBitDepth: 10 },
    ],
    audio: ['aac', 'mp3'],
  },
  { container: 'webm', video: [{ codec: 'vp9', maxBitDepth: 8 }], audio: ['opus'] },
  { container: 'mp3', video: [], audio: ['mp3'] },
];
const plays = (more: Partial<FileDetails>) => canPlay(details(more), 'mp4', FORMATS);

describe('playbackContainer', () => {
  it('tells WebM from Matroska by the name of the file', () => {
    expect(playbackContainer(details({ container: 'matroska' }), 'a/Film.WEBM')).toBe('webm');
    expect(playbackContainer(details({ container: 'matroska' }), 'a/Film.mkv')).toBe('matroska');
  });
  it('knows no type for what browsers never play', () => {
    expect(playbackContainer(details({ container: 'avi' }), 'Film.avi')).toBeNull();
  });
});

describe('contentType', () => {
  it('depends on whether there is a picture', () => {
    expect(contentType('mp4', details())).toBe('video/mp4');
    expect(contentType('mp4', details({ video: null }))).toBe('audio/mp4');
  });
});

describe('canPlay', () => {
  it('needs the container, the picture and the sound together', () => {
    expect(plays({})).toBe(true);
    expect(canPlay(details(), 'matroska', FORMATS)).toBe(false);
    // H.264 plays in MP4, but not in WebM.
    expect(canPlay(details(), 'webm', FORMATS)).toBe(false);
    expect(plays({ video: { ...VIDEO, codec: 'av1' } })).toBe(false);
    expect(plays({ audio: [{ ...AUDIO, codec: 'dts' }] })).toBe(false);
  });
  it('plays a file without sound, and one without a picture', () => {
    expect(plays({ audio: [] })).toBe(true);
    const song = details({ video: null, audio: [{ ...AUDIO, codec: 'mp3' }] });
    expect(canPlay(song, 'mp3', FORMATS)).toBe(true);
  });
  it('goes by the sound track that a browser starts with', () => {
    const dts = { ...AUDIO, codec: 'dts' };
    expect(plays({ audio: [dts, AUDIO] })).toBe(false);
    expect(plays({ audio: [dts, { ...AUDIO, default: true }] })).toBe(true);
  });
  it('refuses more bits, finer colors and Dolby Vision without a fallback', () => {
    const tenBit = { pixelFormat: 'yuv420p10le', bitDepth: 10 };
    expect(plays({ video: { ...VIDEO, ...tenBit } })).toBe(false);
    expect(plays({ video: { ...VIDEO, ...tenBit, codec: 'hevc' } })).toBe(true);
    expect(plays({ video: { ...VIDEO, pixelFormat: 'yuv422p' } })).toBe(false);
    const dolby = (fallback: 'hdr10' | null) =>
      plays({ video: { ...VIDEO, codec: 'hevc', dolbyVision: { profile: 8, fallback } } });
    expect(dolby('hdr10')).toBe(true);
    expect(dolby(null)).toBe(false);
  });
});

describe('compareQuality', () => {
  it('puts the larger picture first, then the higher bit rate', () => {
    const small = details({ video: { ...VIDEO, width: 1280, height: 720 }, bitRate: 9000 });
    const large = details({ bitRate: 2000 });
    const larger = details({ bitRate: 3000 });
    expect([small, large, larger].sort(compareQuality)).toEqual([larger, large, small]);
  });
});
