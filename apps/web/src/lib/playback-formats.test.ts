import { describe, expect, it } from 'vitest';
import { PLAYBACK_START_REQUEST } from '@mediarr/shared';
import { playableVideoFormats } from './playback-formats';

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
