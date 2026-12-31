import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { createAudioPlayer, type AudioList, type AudioPlayer } from './audio-player';
import { storeVolume } from './device-volume';
import { takeOver } from './now-playing';
import { breakDown, fakePlayback, loaded, playTo, sessionFixture } from '../test/video';

/** The queue of the music player (#613). */

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  api: {
    startPlayback: vi.fn(),
    keepPlaybackAlive: vi.fn(),
    endPlayback: vi.fn(),
    titleProgress: vi.fn(),
    reportProgress: vi.fn(),
  },
}));

const LENGTH = 200;

function albumOf(...canPlay: boolean[]): AudioList {
  return {
    ...{ type: 'album', id: 'album', name: 'Album', creator: 'Band', artwork: null },
    items: canPlay.map((can, at) => ({
      ...{ title: { type: 'track', id: `t${at}` }, name: `Track ${at}`, number: at + 1 },
      ...{ durationMs: null, canPlay: can },
    })),
  };
}

let elements: HTMLAudioElement[];
let player: AudioPlayer;

const settle = () => vi.advanceTimersByTimeAsync(0);
const element = (id: string) =>
  elements.find((audio) => audio.getAttribute('src')?.includes(`/${id}/`));
const current = () => {
  const { list, index } = player.getState();
  return list?.items[index]?.title.id;
};
const started = () => vi.mocked(api.startPlayback).mock.calls.map(([{ title }]) => title.id);
const ended = (id: string) => vi.mocked(api.endPlayback).mock.calls.some(([one]) => one === id);

/** The browser has the file. */
async function load(id: string) {
  await settle();
  loaded(element(id)!, LENGTH);
  await settle();
}

async function finish(id: string) {
  const audio = element(id)!;
  playTo(audio, LENGTH);
  // As browsers do, "paused" comes first.
  Object.defineProperty(audio, 'ended', { value: true, configurable: true });
  audio.pause();
  audio.dispatchEvent(new Event('ended'));
  Object.defineProperty(audio, 'ended', { value: false, configurable: true });
  await settle();
}

function refuse(id: string, code: string, status = 409) {
  const before = vi.mocked(api.startPlayback).getMockImplementation()!;
  vi.mocked(api.startPlayback).mockImplementation(async (request) => {
    if (request.title.id === id) throw new ApiError(status, { error: code });
    return before(request);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  localStorage.clear();
  fakePlayback();
  elements = [];
  const RealAudio = window.Audio;
  vi.stubGlobal('Audio', function FakeAudio() {
    const audio = new RealAudio();
    elements.push(audio);
    return audio;
  });
  vi.mocked(api.startPlayback).mockImplementation(async ({ title }) => ({
    ...sessionFixture(title.id),
    durationMs: LENGTH * 1000,
  }));
  vi.mocked(api.endPlayback).mockResolvedValue(undefined);
  vi.mocked(api.keepPlaybackAlive).mockResolvedValue(undefined);
  player = createAudioPlayer();
});

afterEach(() => {
  player.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('createAudioPlayer', () => {
  it('loads the next track ahead and starts it when the first one ends', async () => {
    player.start(albumOf(true, true));
    await load('t0');
    playTo(element('t0')!, 100);
    await settle();
    expect(started()).toEqual(['t0']);

    playTo(element('t0')!, 175);
    await load('t1');
    expect(started()).toEqual(['t0', 't1']);
    expect(element('t1')!.paused).toBe(true);
    expect(current()).toBe('t0');

    await finish('t0');
    expect(current()).toBe('t1');
    expect(element('t1')!.paused).toBe(false);
    expect(player.getState()).toMatchObject({ isPlaying: true, positionMs: 0, hasNext: false });
    expect(started()).toEqual(['t0', 't1']);
    expect(ended('t0')).toBe(true);
  });

  it('starts later once a click has unlocked it, without another unlock', async () => {
    const loads = vi.spyOn(HTMLMediaElement.prototype, 'load');
    player.unlock();
    expect(loads.mock.contexts).toEqual(elements);
    loads.mockClear();
    player.start(albumOf(true));
    await load('t0');
    expect(element('t0')!.paused).toBe(false);
    expect(loads.mock.contexts).not.toContain(elements[1]);
  });

  it('keeps no position on the server for a track', async () => {
    player.start(albumOf(true));
    await load('t0');
    playTo(element('t0')!, 100);
    await vi.advanceTimersByTimeAsync(30_000);
    player.pause();
    expect(api.titleProgress).not.toHaveBeenCalled();
    expect(api.reportProgress).not.toHaveBeenCalled();
  });

  it('goes back to the start, paused, after the last track, and repeats when asked to', async () => {
    player.start(albumOf(true, true), 1);
    await load('t1');
    await finish('t1');
    expect(current()).toBe('t0');
    expect(player.getState()).toMatchObject({ isPlaying: false, phase: 'ready' });
    expect(started()).toEqual(['t1']);

    player.setRepeating(true);
    player.start(albumOf(true, true), 1);
    await load('t1');
    await finish('t1');
    expect(current()).toBe('t0');
    expect(player.getState().isPlaying).toBe(true);
  });

  it('skips tracks without a file', async () => {
    player.start(albumOf(false, true, false, true, false));
    await load('t1');
    expect(current()).toBe('t1');
    player.next();
    await load('t3');
    expect(current()).toBe('t3');
    expect(player.getState().hasNext).toBe(false);
    player.previous();
    expect(current()).toBe('t1');
  });

  it('skips and marks a track whose file does not play', async () => {
    refuse('t0', 'file_unreadable');
    player.start(albumOf(true, true));
    await load('t1');
    expect(current()).toBe('t1');
    expect(player.getState()).toMatchObject({ phase: 'ready', isPlaying: true, error: null });
    expect([...player.getState().broken]).toEqual(['t0']);
  });

  it('marks one that fails while it is loaded ahead, without a pause in the music', async () => {
    refuse('t1', 'file_gone', 404);
    player.start(albumOf(true, true, true));
    await load('t0');
    playTo(element('t0')!, 175);
    await settle();
    expect(player.getState()).toMatchObject({ isPlaying: true, phase: 'ready' });
    expect([...player.getState().broken]).toEqual(['t1']);
    playTo(element('t0')!, 176);
    await load('t2');
    await finish('t0');
    expect(current()).toBe('t2');
  });

  it('skips a track that the browser breaks on', async () => {
    player.start(albumOf(true, true));
    await load('t0');
    for (let tries = 0; tries < 3; tries += 1) {
      const audio = element('t0');
      if (audio) breakDown(audio, 3);
      await settle();
    }
    expect(current()).toBe('t1');
  });

  it('says why when nothing is left, and tries again', async () => {
    refuse('t0', 'file_unreadable');
    player.start(albumOf(true));
    await settle();
    expect(player.getState()).toMatchObject({ phase: 'failed', isPlaying: false });

    vi.mocked(api.startPlayback).mockResolvedValue(sessionFixture('t0'));
    player.play();
    await load('t0');
    expect(player.getState()).toMatchObject({ phase: 'ready', isPlaying: true });
    expect(player.getState().broken.size).toBe(0);
  });

  it('does not go through the whole album when it is the server that has a problem', async () => {
    refuse('t0', 'disk_full', 507);
    player.start(albumOf(true, true, true));
    await settle();
    expect(player.getState().phase).toBe('failed');
    expect(started()).toEqual(['t0']);
  });

  it('stops after a few files that cannot be reached', async () => {
    for (const id of ['t0', 't1', 't2', 't3']) refuse(id, 'file_unreachable', 503);
    player.start(albumOf(true, true, true, true));
    await settle();
    await settle();
    expect(player.getState().phase).toBe('failed');
    expect(started()).toEqual(['t0', 't1']);
    // It is the drive: nothing is wrong with the one that was skipped.
    expect(player.getState().broken.size).toBe(0);
  });

  it.each(['file_not_found', 'file_not_readable', 'file_io_error', 'file_outside_root_folder'])(
    'does the same for an admin, who is told %s',
    async (code) => {
      for (const id of ['t0', 't1', 't2', 't3']) refuse(id, code, 503);
      player.start(albumOf(true, true, true, true));
      await settle();
      await settle();
      expect(player.getState().phase).toBe('failed');
      expect(started()).toEqual(['t0', 't1']);
      expect(player.getState().broken.size).toBe(0);
    },
  );

  it('skips and marks a single file that cannot be reached', async () => {
    refuse('t0', 'file_not_found', 503);
    refuse('t2', 'file_not_found', 503);
    player.start(albumOf(true, true, true, true));
    await load('t1');
    // This one plays, so the next failure is not the second in a row.
    playTo(element('t1')!, 50);
    player.next();
    await load('t3');
    expect(current()).toBe('t3');
    expect([...player.getState().broken]).toEqual(['t0', 't2']);
  });

  it('plays every track once when shuffled, the chosen one first', async () => {
    player.setShuffled(true);
    player.start(albumOf(true, true, true, true), 2);
    const played = [current()];
    while (player.getState().hasNext) {
      player.next();
      played.push(current());
    }
    expect(played[0]).toBe('t2');
    expect([...played].sort()).toEqual(['t0', 't1', 't2', 't3']);
  });

  it('drops what it loaded ahead when something else comes next', async () => {
    player.start(albumOf(true, true, true));
    await load('t0');
    playTo(element('t0')!, 175);
    await load('t1');
    const other = { ...albumOf(true, true), id: 'other' };
    other.items = other.items.map((item) => ({ ...item, title: { type: 'track', id: `o${item.number}` } }));
    // The same place in another list.
    player.start(other, 1);
    await load('o2');
    expect(current()).toBe('o2');
    expect(element('o2')!.paused).toBe(false);
    expect(ended('t1')).toBe(true);
  });

  it('goes to the start of a track first, then to the one before', async () => {
    player.start(albumOf(true, true), 1);
    await load('t1');
    playTo(element('t1')!, 50);
    player.previous();
    expect(current()).toBe('t1');
    expect(element('t1')!.currentTime).toBe(0);
    playTo(element('t1')!, 1);
    player.previous();
    expect(current()).toBe('t0');
  });

  it('is paused by whatever else starts to play', async () => {
    player.start(albumOf(true));
    await load('t0');
    takeOver(() => undefined);
    expect(player.getState().isPlaying).toBe(false);
  });

  it('does not start after all when something else started while it loaded', async () => {
    player.start(albumOf(true));
    await settle();
    const pauseVideo = vi.fn();
    takeOver(pauseVideo);
    expect(player.getState().isPlaying).toBe(false);
    await load('t0');
    expect(element('t0')!.paused).toBe(true);
    expect(pauseVideo).not.toHaveBeenCalled();
  });

  it('goes on as loud as the video player was left', async () => {
    player.start(albumOf(true, true));
    await load('t0');
    player.pause();
    storeVolume({ level: 0.2, isMuted: false });
    player.play();
    expect(player.getState().volume).toEqual({ level: 0.2, isMuted: false });
    expect(elements.map(({ volume }) => volume)).toEqual([0.2, 0.2]);

    // Also when nothing is loaded.
    player.pause();
    player.next();
    storeVolume({ level: 0.4, isMuted: true });
    player.play();
    expect(player.getState().volume).toEqual({ level: 0.4, isMuted: true });
    expect(elements.map(({ muted }) => muted)).toEqual([true, true]);
  });

  it('keeps its volume when the browser stores nothing', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage is off', 'SecurityError');
    });
    player.start(albumOf(true));
    await load('t0');
    player.setVolume({ level: 0.3, isMuted: false });
    player.pause();
    player.play();
    expect(player.getState().volume.level).toBe(0.3);
    setItem.mockRestore();
    player.setVolume({ level: 1, isMuted: false });
  });

  it('asks the server for a whole number of milliseconds', async () => {
    const settings = { positionMs: 0, durationMs: 200_000, isShuffled: false, isRepeating: false };
    player.restore(albumOf(true), 0, settings);
    // As a lock screen sends it.
    player.seek(61_234.5);
    player.play();
    await settle();
    expect(vi.mocked(api.startPlayback).mock.calls[0]![0].positionMs).toBe(61_235);
  });

  it('shows what was there before, and asks the server only on Play', async () => {
    const settings = { positionMs: 60_000, durationMs: 200_000, isShuffled: false, isRepeating: true };
    player.restore(albumOf(true, true), 1, settings);
    await settle();
    expect(current()).toBe('t1');
    expect(player.getState()).toMatchObject({ ...settings, isPlaying: false });
    expect(api.startPlayback).not.toHaveBeenCalled();
    player.play();
    await load('t1');
    expect(element('t1')!.currentTime).toBe(60);
    // Too late: something is playing.
    player.restore(albumOf(true), 0, settings);
    expect(current()).toBe('t1');
  });

  it('empties itself when it is stopped, also while a track is loading', async () => {
    player.start(albumOf(true));
    player.stop();
    await settle();
    expect(player.getState()).toMatchObject({ list: null, isPlaying: false });
    expect(elements.every((audio) => !audio.getAttribute('src'))).toBe(true);
    // Nothing was asked for yet, so there is nothing to end.
    expect(started()).toEqual([]);

    player.start(albumOf(true));
    await load('t0');
    player.stop();
    expect(element('t0')).toBeUndefined();
    expect(ended('t0')).toBe(true);
  });
});
