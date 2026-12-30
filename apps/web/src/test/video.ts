import { vi } from 'vitest';
import type { PlaybackSessionDto } from '@mediarr/shared';

/** jsdom has the element but plays nothing: this does what a browser reports. */
export function fakePlayback() {
  const paused = new WeakMap<HTMLMediaElement, boolean>();
  const isPaused = (video: HTMLMediaElement) => paused.get(video) ?? true;
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    return isPaused(this);
  });
  const play = vi
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockImplementation(async function (this: HTMLMediaElement) {
      if (!isPaused(this)) return;
      paused.set(this, false);
      this.dispatchEvent(new Event('play'));
    });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (isPaused(this)) return;
    paused.set(this, true);
    this.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    paused.set(this, true);
    this.currentTime = 0;
  });
  return { play };
}

export function loaded(video: HTMLVideoElement, seconds: number): void {
  Object.defineProperty(video, 'duration', { value: seconds, configurable: true });
  video.dispatchEvent(new Event('loadedmetadata'));
}

export function playTo(video: HTMLVideoElement, seconds: number): void {
  video.currentTime = seconds;
  video.dispatchEvent(new Event('timeupdate'));
}

/** With a code of MediaError. */
export function breakDown(video: HTMLVideoElement, code: number): void {
  Object.defineProperty(video, 'error', { value: { code }, configurable: true });
  video.dispatchEvent(new Event('error'));
}

export function sessionFixture(id: string): PlaybackSessionDto {
  return {
    id,
    streamUrl: `/api/v1/playback/sessions/${id}/stream`,
    contentType: 'video/mp4',
    conversion: null,
    quality: { options: [null], current: null },
    durationMs: 600_000,
    keepAliveSeconds: 60,
    container: 'mp4',
    video: null,
    audio: [],
    subtitles: [],
  };
}

export const NO_PROGRESS = {
  positionMs: null,
  durationMs: null,
  place: null,
  progress: null,
  played: false,
  notInterested: false,
  hasFile: true,
};
