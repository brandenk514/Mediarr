import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlaybackSessions, type PlaybackSource } from './sessions.js';

const SOURCE: PlaybackSource = {
  ...{ userId: 'anna', moduleId: 'movies', path: '/media/film.mp4' },
  ...{ size: 1, modifiedAt: new Date(0), contentType: 'video/mp4' },
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('createPlaybackSessions', () => {
  it('knows a session only for the user who started it', () => {
    const sessions = createPlaybackSessions();
    const id = sessions.start(SOURCE);
    expect(sessions.openStream(id, 'ben')).toBeNull();
    expect(sessions.keepAlive(id, 'ben')).toBe(false);
    expect(sessions.end(id, 'ben')).toBe(false);
    expect(sessions.openStream(id, 'anna')?.source).toBe(SOURCE);
    expect(sessions.end(id, 'anna')).toBe(true);
    expect(sessions.openStream(id, 'anna')).toBeNull();
  });

  it('ends a session that nobody uses, and its streams', () => {
    const sessions = createPlaybackSessions({ idleMs: 1000 });
    const id = sessions.start(SOURCE);
    const stream = sessions.openStream(id, 'anna')!;
    vi.advanceTimersByTime(900);
    stream.active();
    vi.advanceTimersByTime(900);
    expect(sessions.keepAlive(id, 'anna')).toBe(true);
    vi.advanceTimersByTime(900);
    expect(stream.signal.aborted).toBe(false);
    vi.advanceTimersByTime(200);
    expect(stream.signal.aborted).toBe(true);
    // The last piece of data does not bring it back.
    stream.active();
    expect(sessions.keepAlive(id, 'anna')).toBe(false);
  });

  it('makes room for a new session by ending the one unused for longest', () => {
    const sessions = createPlaybackSessions({ maxPerUser: 2 });
    const other = sessions.start({ ...SOURCE, userId: 'ben' });
    const first = sessions.start(SOURCE);
    const second = sessions.start(SOURCE);
    sessions.keepAlive(first, 'anna');
    const third = sessions.start(SOURCE);
    expect([first, second, third].map((id) => sessions.keepAlive(id, 'anna'))).toEqual([
      true,
      false,
      true,
    ]);
    expect(sessions.keepAlive(other, 'ben')).toBe(true);
  });

  it('stops the oldest stream when a session has too many', () => {
    const sessions = createPlaybackSessions({ maxStreams: 2 });
    const id = sessions.start(SOURCE);
    const open = () => sessions.openStream(id, 'anna')!;
    const [first, second] = [open(), open()];
    second.close();
    const third = open();
    expect(first.signal.aborted).toBe(false);
    open();
    expect(first.signal.aborted).toBe(true);
    expect(third.signal.aborted).toBe(false);
  });
});
