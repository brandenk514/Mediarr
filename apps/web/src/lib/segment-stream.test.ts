import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadSegments } from './segment-stream';

type Listener = (event: string, data: { fatal: boolean; type: string }) => void;
const hls = vi.hoisted(() => ({ listeners: [] as Listener[], destroy: vi.fn() }));

vi.mock('hls.js/light', () => ({
  default: class {
    static Events = { ERROR: 'hlsError' };
    static ErrorTypes = { NETWORK_ERROR: 'networkError' };
    destroy = hls.destroy;
    loadSource = vi.fn();
    attachMedia = vi.fn();
    on(_event: string, listener: Listener) {
      hls.listeners.push(listener);
    }
  },
}));

let video: HTMLVideoElement;
let onFail: ReturnType<typeof vi.fn<() => void>>;
let stop: () => void;

beforeEach(async () => {
  vi.stubGlobal('MediaSource', { isTypeSupported: () => true });
  hls.listeners = [];
  video = document.createElement('video');
  onFail = vi.fn<() => void>();
  stop = loadSegments(video, '/index.m3u8', 0, onFail);
  await vi.waitFor(() => expect(hls.listeners).toHaveLength(1));
});
afterEach(() => vi.unstubAllGlobals());

function loadedUntil(end: number): void {
  const buffered = { length: 1, start: () => 0.08, end: () => end };
  Object.defineProperty(video, 'buffered', { value: buffered, configurable: true });
}
const breakDown = (type: string, fatal = true) => hls.listeners[0]!('hlsError', { fatal, type });
function playTo(seconds: number): void {
  video.currentTime = seconds;
  video.dispatchEvent(new Event('timeupdate'));
}

it('plays what has loaded before it says that the server has no more', () => {
  loadedUntil(60);
  breakDown('networkError');
  playTo(30);
  // Such as after a step back.
  video.dispatchEvent(new Event('waiting'));
  expect(onFail).not.toHaveBeenCalled();
  playTo(59.8);
  playTo(59.9);
  expect(onFail).toHaveBeenCalledOnce();
});

it('says at once that nothing came, or that the browser cannot play it', () => {
  breakDown('networkError', false);
  expect(onFail).not.toHaveBeenCalled();
  breakDown('networkError');
  expect(onFail).toHaveBeenCalledTimes(1);
  loadedUntil(60);
  breakDown('mediaError');
  expect(onFail).toHaveBeenCalledTimes(2);
});

it('says nothing any more once the stream was taken out', () => {
  loadedUntil(60);
  breakDown('networkError');
  stop();
  playTo(60);
  expect(onFail).not.toHaveBeenCalled();
  expect(hls.destroy).toHaveBeenCalledOnce();
});
