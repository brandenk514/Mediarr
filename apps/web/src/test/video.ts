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
    setReadyState(this, 0);
    this.currentTime = 0;
  });
  return { play };
}

export function setReadyState(video: HTMLMediaElement, value: number): void {
  Object.defineProperty(video, 'readyState', { value, configurable: true });
}

export function loaded(video: HTMLMediaElement, seconds: number): void {
  Object.defineProperty(video, 'duration', { value: seconds, configurable: true });
  setReadyState(video, 1);
  video.dispatchEvent(new Event('loadedmetadata'));
  setReadyState(video, 2);
  video.dispatchEvent(new Event('loadeddata'));
}

export function playTo(video: HTMLMediaElement, seconds: number): void {
  video.currentTime = seconds;
  video.dispatchEvent(new Event('timeupdate'));
}

/** With a code of MediaError. */
export function breakDown(video: HTMLMediaElement, code: number): void {
  Object.defineProperty(video, 'error', { value: { code }, configurable: true });
  video.dispatchEvent(new Event('error'));
}

export function sessionFixture(id: string): PlaybackSessionDto {
  return {
    id,
    fileId: 'f1',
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
    selection: { audio: null, subtitles: null, forcedSubtitles: null },
    audiobook: null,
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

/** jsdom has no text tracks. This one shows what a browser would at `video.currentTime`. */
export function fakeTextTracks() {
  class FakeCue {
    constructor(
      readonly startTime: number,
      readonly endTime: number,
      readonly text: string,
    ) {}
  }
  vi.stubGlobal('VTTCue', FakeCue);
  const cues = new Set<FakeCue>();
  const track = Object.assign(new EventTarget(), {
    mode: 'disabled',
    activeCues: [] as FakeCue[],
    addCue: (cue: FakeCue) => void cues.add(cue),
    removeCue: (cue: FakeCue) => void cues.delete(cue),
  });
  HTMLMediaElement.prototype.addTextTrack = () => track as unknown as TextTrack;
  return {
    track,
    /** In seconds of the video, as the browser has them. */
    cues: () => [...cues].map(({ startTime, endTime, text }) => [startTime, endTime, text]),
    playTo(video: HTMLMediaElement, seconds: number) {
      video.currentTime = seconds;
      track.activeCues = [...cues].filter(
        ({ startTime, endTime }) => startTime <= seconds && endTime > seconds,
      );
      track.dispatchEvent(new Event('cuechange'));
      video.dispatchEvent(new Event('timeupdate'));
    },
  };
}

type Session = PlaybackSessionDto;
export const audioFixture = (index: number, language: string | null, more: Partial<Session['audio'][number]> = {}) => ({
  ...{ index, language, name: null, default: false, commentary: false },
  ...{ codec: 'aac', channels: 2, audioDescription: false },
  ...more,
});
export const subtitlesFixture = (id: string, language: string | null, more: Partial<Session['subtitles'][number]> = {}) => ({
  ...{ id, language, name: null, default: false, commentary: false },
  ...{ forced: false, hearingImpaired: false, isPicture: false },
  ...more,
});
