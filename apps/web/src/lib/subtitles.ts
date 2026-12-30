import type { PlaybackCue } from '@mediarr/shared';
import { api } from './api';

/**
 * Times the subtitles of a video (#611). The browser knows best what is on at
 * the moment, so they go into a text track of its own. That one stays hidden,
 * and the player draws the text, where its controls do not cover it. Only an
 * iPhone in full screen shows nothing but the browser's track.
 */

export interface SubtitleView {
  /** What to show now, each with its line breaks. */
  texts: string[];
  /** The server could not read them. */
  hasFailed: boolean;
}

export interface SubtitleSource {
  sessionId: string;
  id: string;
}

export interface Subtitles {
  /** Null for none. `offsetMs` is where in the title the video begins. */
  show(source: SubtitleSource | null, offsetMs: number): void;
  /** Later by so much, or earlier when it is below zero. */
  setDelay(ms: number): void;
  /** Has the text loaded for where the viewer is. To be called while it plays. */
  follow(positionMs: number): void;
  close(): void;
}

/** What comes so soon is loaded ahead. */
const AHEAD_MS = 60_000;
const RETRY_AFTER_MS = 10_000;
/** After so many in a row, it says that they do not load, and goes on trying. */
const FAILURES_TO_TELL = 2;

/** They cannot be taken out of a video again, so each one has one for all its titles. */
const textTracks = new WeakMap<HTMLMediaElement, TextTrack>();
function textTrackOf(video: HTMLMediaElement): TextTrack {
  const track = textTracks.get(video) ?? video.addTextTrack('subtitles');
  textTracks.set(video, track);
  return track;
}

/** The browser would read markup in it. */
const escapeText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function createSubtitles(
  video: HTMLMediaElement,
  onChange: (view: SubtitleView) => void,
): Subtitles {
  let source: SubtitleSource | null = null;
  let offsetMs = 0;
  let delayMs = 0;
  let cues: PlaybackCue[] = [];
  const known = new Set<string>();
  /** The part of the title that `cues` is about; `untilMs` null for up to the end. */
  let covered: { fromMs: number; untilMs: number | null } | null = null;
  let loading: { fromMs: number; controller: AbortController } | null = null;
  let failures = 0;
  let retryAt = 0;
  let positionMs = 0;
  let view: SubtitleView = { texts: [], hasFailed: false };
  let track: TextTrack | null = null;
  const texts = new Map<TextTrackCue, string>();

  function tell(changes: Partial<SubtitleView>): void {
    const next = { ...view, ...changes };
    const isSame =
      next.hasFailed === view.hasFailed && next.texts.join('\0') === view.texts.join('\0');
    view = next;
    if (!isSame) onChange(view);
  }

  function onCueChange(): void {
    const active = [...(track?.activeCues ?? [])];
    tell({ texts: active.flatMap((cue) => texts.get(cue) ?? []) });
  }

  function add({ startMs, endMs, text }: PlaybackCue): void {
    const start = Math.max(0, startMs + delayMs - offsetMs) / 1000;
    const end = (endMs + delayMs - offsetMs) / 1000;
    if (track === null || end <= start) return;
    const cue = new VTTCue(start, end, escapeText(text));
    texts.set(cue, text);
    track.addCue(cue);
  }

  /** The browser tells only of what begins or ends while it plays. */
  function showNow(): void {
    const now = video.currentTime;
    tell({
      texts: [...texts].flatMap(([cue, text]) =>
        cue.startTime <= now && cue.endTime > now ? [text] : [],
      ),
    });
  }

  function rebuild(): void {
    for (const cue of texts.keys()) track?.removeCue(cue);
    texts.clear();
    for (const cue of cues) add(cue);
    showNow();
  }

  function forget(): void {
    loading?.controller.abort();
    loading = null;
    covered = null;
    cues = [];
    known.clear();
    failures = 0;
    retryAt = 0;
  }

  async function load(fromMs: number): Promise<void> {
    if (source === null) return;
    loading?.controller.abort();
    const own = { fromMs, controller: new AbortController() };
    loading = own;
    try {
      const { signal } = own.controller;
      const answer = await api.subtitleCues(source.sessionId, source.id, fromMs, signal);
      if (loading !== own) return;
      loading = null;
      const isNext = covered !== null && covered.untilMs === fromMs;
      covered = { fromMs: isNext ? covered!.fromMs : fromMs, untilMs: answer.untilMs };
      failures = 0;
      for (const cue of answer.cues) {
        // One that is on when two pieces meet is in both.
        const key = `${cue.startMs} ${cue.endMs} ${cue.text}`;
        if (known.has(key)) continue;
        known.add(key);
        cues.push(cue);
        add(cue);
      }
      showNow();
      tell({ hasFailed: false });
      check();
    } catch {
      if (loading !== own) return;
      loading = null;
      failures += 1;
      retryAt = performance.now() + RETRY_AFTER_MS;
      if (failures >= FAILURES_TO_TELL) tell({ hasFailed: true });
    }
  }

  function check(): void {
    if (source === null) return;
    const wantedMs = Math.max(0, Math.round(positionMs - delayMs));
    const isIn = (from: number, until: number) => wantedMs >= from && wantedMs <= until;
    if (loading !== null) {
      const { fromMs } = loading;
      // Else the viewer went elsewhere in the meantime.
      if (isIn(fromMs - AHEAD_MS, fromMs + AHEAD_MS)) return;
    } else if (performance.now() < retryAt) return;
    if (covered === null || !isIn(covered.fromMs, covered.untilMs ?? Infinity)) {
      void load(wantedMs);
    } else if (covered.untilMs !== null && covered.untilMs - wantedMs < AHEAD_MS) {
      if (loading?.fromMs !== covered.untilMs) void load(covered.untilMs);
    }
  }

  // An iPhone plays full screen on its own, without anything the page draws.
  const showOwn = () => track && (track.mode = 'showing');
  const hideOwn = () => track && (track.mode = 'hidden');
  video.addEventListener('webkitbeginfullscreen', showOwn);
  video.addEventListener('webkitendfullscreen', hideOwn);

  function show(next: SubtitleSource | null, nextOffsetMs: number): void {
    const isSame = next?.id === source?.id;
    source = next;
    offsetMs = nextOffsetMs;
    if (next !== null && track === null) {
      track = textTrackOf(video);
      // Hidden, it still says what is on; disabled, it would not.
      if (track.mode === 'disabled') track.mode = 'hidden';
      track.addEventListener('cuechange', onCueChange);
    }
    if (isSame) {
      // The one before may be about a session that has ended.
      loading?.controller.abort();
      loading = null;
      retryAt = 0;
    } else {
      forget();
      tell({ hasFailed: false });
    }
    rebuild();
    check();
  }

  return {
    show,
    setDelay(ms) {
      delayMs = ms;
      rebuild();
      check();
    },
    follow(ms) {
      positionMs = ms;
      check();
    },
    close() {
      show(null, 0);
      track?.removeEventListener('cuechange', onCueChange);
      video.removeEventListener('webkitbeginfullscreen', showOwn);
      video.removeEventListener('webkitendfullscreen', hideOwn);
    },
  };
}
