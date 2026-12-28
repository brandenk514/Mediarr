import { describe, expect, it } from 'vitest';
import { isPlaybackTraffic } from './traffic.js';

describe('isPlaybackTraffic', () => {
  it.each([
    '/api/v1/playback/sessions/abc/stream',
    '/api/v1/playback/sessions/abc/stream?x=1',
    '/API/v1/playback/sessions/abc/Stream/',
    '/api/v1/playback/sessions/abc/keep-alive',
  ])('counts %s', (url) => expect(isPlaybackTraffic(url)).toBe(true));

  it.each([
    '/api/v1/playback/sessions',
    '/api/v1/playback/sessions/abc',
    '/api/v1/playback/sessions/abc/streams',
    '/api/v1/home?next=/api/v1/playback/sessions/abc/stream',
  ])('does not count %s', (url) => expect(isPlaybackTraffic(url)).toBe(false));
});
