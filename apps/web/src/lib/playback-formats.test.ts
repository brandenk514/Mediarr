import { describe, expect, it } from 'vitest';
import { PLAYBACK_START_REQUEST } from '@mediarr/shared';
import { playableAudioFormats, playableVideoFormats } from './playback-formats';

const browser = (...plays: string[]) => ({
  canPlayType: (type: string): CanPlayTypeResult => (plays.includes(type) ? 'probably' : ''),
});

describe('playableVideoFormats', () => {
  it('names what the browser plays as ffmpeg does, per container', () => {
    const formats = playableVideoFormats(
      browser(
        'video/mp4; codecs="avc1.640028"',
        'video/mp4; codecs="hvc1.2.4.L120.90"',
        'video/mp4; codecs="hvc1.1.6.L120.90"',
        'video/mp4; codecs="mp4a.40.2"',
        'video/webm; codecs="vp8"',
        'video/webm; codecs="opus"',
      ),
    );
    expect(formats).toEqual([
      {
        container: 'mp4',
        video: [{ codec: 'h264', maxBitDepth: 8 }, { codec: 'hevc', maxBitDepth: 10 }],
        audio: ['aac'],
      },
      { container: 'webm', video: [{ codec: 'vp8', maxBitDepth: 8 }], audio: ['opus'] },
    ]);
  });

  it('is a list that the server takes, also when everything plays', () => {
    const formats = playableVideoFormats({ canPlayType: () => 'maybe' });
    const title = { type: 'movie', id: '868eeaca-e541-4831-becc-72b7fa3ad87a' };
    expect(PLAYBACK_START_REQUEST.safeParse({ title, formats }).success).toBe(true);
  });
});

describe('playableAudioFormats', () => {
  it('names music files as ffmpeg does', () => {
    const formats = playableAudioFormats(
      browser(
        'audio/mpeg',
        'audio/flac',
        'audio/mp4; codecs="mp4a.40.2"',
        'audio/ogg; codecs="vorbis"',
        'audio/wav; codecs="1"',
      ),
    );
    expect(formats).toEqual([
      { container: 'mp4', video: [], audio: ['aac'] },
      { container: 'ogg', video: [], audio: ['vorbis'] },
      { container: 'mp3', video: [], audio: ['mp3'] },
      { container: 'flac', video: [], audio: ['flac'] },
      { container: 'wav', video: [], audio: ['pcm_u8', 'pcm_s16le', 'pcm_s24le'] },
    ]);
  });

  it('is a list that the server takes, also when everything plays', () => {
    const formats = playableAudioFormats({ canPlayType: () => 'maybe' });
    const title = { type: 'track', id: '868eeaca-e541-4831-becc-72b7fa3ad87a' };
    expect(PLAYBACK_START_REQUEST.safeParse({ title, formats }).success).toBe(true);
  });
});
