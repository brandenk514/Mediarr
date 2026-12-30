import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeTextTracks, setReadyState } from '../test/video';
import { api, ApiError } from './api';
import { createSubtitles, type Subtitles, type SubtitleView } from './subtitles';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  api: { subtitleCues: vi.fn() },
}));

const SOURCE = { sessionId: 's1', fileId: 'f1', id: '3' };
const cue = (from: number, to: number, text: string) => ({
  ...{ startMs: from * 1000, endMs: to * 1000, text },
});
const settle = () => vi.advanceTimersByTimeAsync(0);
const asked = () => vi.mocked(api.subtitleCues).mock.calls.map(([session, , fromMs]) => `${session} ${fromMs / 1000}`);

let video: HTMLVideoElement;
let tracks: ReturnType<typeof fakeTextTracks>;
let subtitles: Subtitles;
let view: SubtitleView;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  tracks = fakeTextTracks();
  video = document.createElement('video');
  setReadyState(video, 1);
  subtitles = createSubtitles(video, (next) => (view = next));
  view = { texts: [], hasFailed: false };
  vi.mocked(api.subtitleCues).mockImplementation(async (_session, _id, fromMs) => ({
    // One every 50 seconds, and pieces of 90 seconds.
    cues: [0, 50, 100, 150, 200, 250]
      .filter((at) => at * 1000 + 5_000 > fromMs && at * 1000 < fromMs + 90_000)
      .map((at) => cue(at, at + 5, `At ${at}`)),
    untilMs: fromMs + 90_000 > 300_000 ? null : fromMs + 90_000,
  }));
});
afterEach(() => {
  subtitles.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('createSubtitles', () => {
  it('shows each text in its time, and nothing in between', async () => {
    subtitles.show(SOURCE, 0);
    await settle();
    expect(view.texts).toEqual(['At 0']);
    tracks.playTo(video, 20);
    expect(view.texts).toEqual([]);
    tracks.playTo(video, 52);
    expect(view.texts).toEqual(['At 50']);
    // The page draws it, not the browser.
    expect(tracks.track.mode).toBe('hidden');
  });

  it('waits for the video to be where it begins', async () => {
    setReadyState(video, 0);
    subtitles.show(SOURCE, 0);
    await settle();
    // The browser would never tell that this one is over.
    expect(view.texts).toEqual([]);
    setReadyState(video, 1);
    video.currentTime = 52;
    video.dispatchEvent(new Event('seeked'));
    expect(view.texts).toEqual(['At 50']);
  });

  it('shows what is on where two pieces meet only once', async () => {
    const pieces = [
      { cues: [cue(1, 2, 'Bus'), cue(85, 92, 'Bus'), cue(86, 87, 'Hi')], untilMs: 90_000 },
      { cues: [cue(80, 100, 'Bus')], untilMs: null },
    ];
    for (const piece of pieces) vi.mocked(api.subtitleCues).mockResolvedValueOnce(piece);
    subtitles.show(SOURCE, 0);
    await settle();
    subtitles.follow(40_000);
    await settle();
    expect(tracks.cues()).toHaveLength(3);
    expect(tracks.cues()).toContainEqual([80, 100, 'Bus']);
    expect(tracks.cues()).toContainEqual([1, 2, 'Bus']);
    tracks.playTo(video, 91);
    expect(view.texts).toEqual(['Bus']);
  });

  it('forgets the text of a file that was replaced', async () => {
    subtitles.show(SOURCE, 0);
    await settle();
    vi.mocked(api.subtitleCues).mockResolvedValueOnce({ cues: [cue(0, 9, 'New')], untilMs: null });
    subtitles.show({ ...SOURCE, sessionId: 's2', fileId: 'f2' }, 0);
    await settle();
    expect(tracks.cues()).toEqual([[0, 9, 'New']]);
  });

  it('loads ahead, and again from where the viewer goes', async () => {
    subtitles.show(SOURCE, 0);
    await settle();
    subtitles.follow(20_000);
    expect(asked()).toEqual(['s1 0']);
    subtitles.follow(31_000);
    subtitles.follow(32_000);
    await settle();
    expect(asked()).toEqual(['s1 0', 's1 90']);
    subtitles.follow(240_000);
    await settle();
    expect(asked()).toEqual(['s1 0', 's1 90', 's1 240']);
    // Up to the end: nothing more to ask for.
    subtitles.follow(299_000);
    await settle();
    expect(asked()).toHaveLength(3);
    expect(tracks.cues()).toHaveLength(5);
  });

  it('goes by where the stream begins, and keeps the text for a new one', async () => {
    subtitles.follow(100_000);
    subtitles.show(SOURCE, 95_000);
    await settle();
    expect(tracks.cues()).toEqual([
      [5, 10, 'At 100'],
      [55, 60, 'At 150'],
    ]);
    subtitles.show({ ...SOURCE, sessionId: 's2' }, 0);
    await settle();
    expect(tracks.cues()).toContainEqual([100, 105, 'At 100']);
    expect(asked()).toEqual(['s1 100']);
  });

  it('shows them earlier or later', async () => {
    subtitles.show(SOURCE, 0);
    await settle();
    subtitles.setDelay(-500);
    expect(tracks.cues()).toEqual([
      [0, 4.5, 'At 0'],
      [49.5, 54.5, 'At 50'],
    ]);
    subtitles.setDelay(1_000);
    expect(tracks.cues()).toContainEqual([51, 56, 'At 50']);
  });

  it('forgets the ones before, also when they are still on their way', async () => {
    subtitles.show(SOURCE, 0);
    const [, , , signal] = vi.mocked(api.subtitleCues).mock.calls[0]!;
    vi.mocked(api.subtitleCues).mockResolvedValueOnce({ cues: [cue(0, 9, 'Hallo')], untilMs: null });
    subtitles.show({ ...SOURCE, id: '4' }, 0);
    expect(signal.aborted).toBe(true);
    await settle();
    expect(view.texts).toEqual(['Hallo']);
    subtitles.show(null, 0);
    expect(view.texts).toEqual([]);
    expect(tracks.cues()).toEqual([]);
  });

  it('tries again later, and says so when it goes on', async () => {
    vi.mocked(api.subtitleCues).mockRejectedValueOnce(new ApiError(409, null));
    vi.mocked(api.subtitleCues).mockRejectedValueOnce(new ApiError(409, null));
    subtitles.show(SOURCE, 0);
    await settle();
    subtitles.follow(1_000);
    expect(asked()).toHaveLength(1);
    expect(view.hasFailed).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    subtitles.follow(2_000);
    await settle();
    expect(view.hasFailed).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    subtitles.follow(3_000);
    await settle();
    expect(view.hasFailed).toBe(false);
    expect(tracks.cues()).toHaveLength(2);
  });

  it('gives an iPhone in full screen the text itself, without markup', async () => {
    vi.mocked(api.subtitleCues).mockResolvedValue({ cues: [cue(0, 9, '<b>a</b> & b')], untilMs: null });
    subtitles.show(SOURCE, 0);
    await settle();
    expect(view.texts).toEqual(['<b>a</b> & b']);
    expect(tracks.cues()).toEqual([[0, 9, '&lt;b&gt;a&lt;/b&gt; &amp; b']]);
    video.dispatchEvent(new Event('webkitbeginfullscreen'));
    expect(tracks.track.mode).toBe('showing');
    video.dispatchEvent(new Event('webkitendfullscreen'));
    expect(tracks.track.mode).toBe('hidden');
  });

  it('knows an iPhone that changed to full screen, or back, while it had no text', async () => {
    const setFullScreen = (value: boolean) =>
      Object.defineProperty(video, 'webkitDisplayingFullscreen', { value, configurable: true });
    setFullScreen(true);
    video.dispatchEvent(new Event('webkitbeginfullscreen'));
    subtitles.show(SOURCE, 0);
    expect(tracks.track.mode).toBe('showing');

    // The next episode, in the same video.
    subtitles.close();
    subtitles = createSubtitles(video, (next) => (view = next));
    setFullScreen(false);
    video.dispatchEvent(new Event('webkitendfullscreen'));
    subtitles.show({ ...SOURCE, sessionId: 's2', fileId: 'f2' }, 0);
    expect(tracks.track.mode).toBe('hidden');
  });
});
