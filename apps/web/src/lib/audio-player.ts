import { onVolumeStored, storedVolume, storeVolume, type Volume } from './device-volume';
import { errorCode } from './error-text';
import { ApiError } from './api';
import { UnplayableError } from './unplayable-error';
import { createVideoPlayer, type VideoPhase, type VideoPlayer, type VideoState } from './video-player';

/**
 * Plays a list of audio one after the other (#613): an album today, audiobooks
 * and podcasts later. `video-player.ts` plays each item; this is the queue
 * around it. The next item is loaded ahead in a second `<audio>`. Neither is in
 * the page, so nothing that happens there interrupts them.
 */

export interface AudioItem {
  title: { type: 'track'; id: string };
  name: string;
  number: number | null;
  /** Null until the player has opened the file. */
  durationMs: number | null;
  /** False without a file; it is then skipped. */
  canPlay: boolean;
}

export interface AudioList {
  type: 'album';
  id: string;
  name: string;
  creator: string;
  artwork: string | null;
  items: readonly AudioItem[];
}

export interface AudioState {
  /** Null while there is nothing to play, and so no bar. */
  list: AudioList | null;
  /** The current item of the list. */
  index: number;
  phase: VideoPhase;
  isPlaying: boolean;
  isWaiting: boolean;
  positionMs: number;
  durationMs: number | null;
  /** With `phase: 'failed'`. */
  error: unknown;
  hasNext: boolean;
  isShuffled: boolean;
  isRepeating: boolean;
  volume: Volume;
  /** Ids of items whose file turned out not to play. They are skipped, too. */
  broken: ReadonlySet<string>;
}

export interface AudioSettings {
  positionMs: number;
  /** What the player found out about the item. */
  durationMs: number | null;
  isShuffled: boolean;
  isRepeating: boolean;
}

export interface AudioPlayer {
  getState(): AudioState;
  subscribe(listener: () => void): () => void;
  /**
   * Lets the player start by itself from now on. Has to be called from a click:
   * phones allow no sound otherwise. For a click that has to wait before `start`.
   */
  unlock(): void;
  /** Has to be called from a click, or after `unlock`. Without an index, from the start. */
  start(list: AudioList, index?: number): void;
  /** Shows a list, paused, unless something else is there already. */
  restore(list: AudioList, index: number, settings: AudioSettings): void;
  /** Also tries again after a failure. */
  play(): void;
  pause(): void;
  toggle(): void;
  next(): void;
  /** To the start of the item, or to the one before when it has only just begun. */
  previous(): void;
  seek(positionMs: number): void;
  setShuffled(isShuffled: boolean): void;
  setRepeating(isRepeating: boolean): void;
  setVolume(volume: Volume): void;
  /** Ends playing and empties the player. */
  stop(): void;
}

const LOAD_AHEAD_MS = 30_000;
/** After so long, "previous" goes to the start of the item. */
const RESTART_AFTER_MS = 3_000;
/** So many files in a row that can't be reached, and it is the drive, not the file. */
const MOST_UNREACHABLE = 2;

const BROKEN_FILE_CODES = new Set([
  'not_found',
  'no_file',
  'file_gone',
  'file_unreadable',
  'format_not_supported',
  'conversion_failed',
]);

/**
 * One file, or a whole drive. The first is all that people who are no admins are
 * told; without its drive, an admin is told that each file is not there.
 */
const UNREACHABLE_CODES = new Set([
  'file_unreachable',
  'file_outside_root_folder',
  'file_not_found',
  'not_a_file',
  'file_not_readable',
  'file_io_error',
]);

function isAboutFile(error: unknown): boolean {
  if (error instanceof UnplayableError) return true;
  return error instanceof ApiError && BROKEN_FILE_CODES.has(errorCode(error) ?? '');
}

const isUnreachable = (error: unknown) =>
  error instanceof ApiError && UNREACHABLE_CODES.has(errorCode(error) ?? '');

function shuffled(numbers: number[]): number[] {
  const result = [...numbers];
  for (let last = result.length - 1; last > 0; last -= 1) {
    const other = Math.floor(Math.random() * (last + 1));
    [result[last], result[other]] = [result[other]!, result[last]!]; // eslint-disable-line security/detect-object-injection -- numbers of our own
  }
  return result;
}

interface Slot {
  audio: HTMLAudioElement;
  /** Null while nothing is loaded. */
  player: VideoPlayer | null;
  state: VideoState | null;
  index: number;
}

const EMPTY = {
  list: null,
  index: 0,
  phase: 'ready',
  isPlaying: false,
  isWaiting: false,
  positionMs: 0,
  durationMs: null,
  error: null,
  hasNext: false,
  broken: new Set<string>(),
} as const;

export function createAudioPlayer(): AudioPlayer {
  let state: AudioState = {
    ...EMPTY,
    isShuffled: false,
    isRepeating: false,
    volume: storedVolume(),
  };
  const listeners = new Set<() => void>();
  /** The items in the order they play in. */
  let order: number[] = [];
  let isUnlocked = false;
  /** Ids of the items just skipped because their files can't be reached. */
  let unreachableInARow: string[] = [];
  /** The next item could not be loaded ahead, so it has to wait for its turn. */
  let cannotLoadAhead = false;

  const newSlot = (): Slot => ({ audio: new Audio(), player: null, state: null, index: -1 });
  let now = newSlot();
  let ahead = newSlot();
  for (const slot of [now, ahead]) {
    slot.audio.preload = 'auto';
    slot.audio.addEventListener('ended', () => {
      if (slot === now && slot.player !== null) onEnded();
    });
  }

  const itemAt = (index: number) => state.list?.items[index]; // eslint-disable-line security/detect-object-injection -- a number of our own
  function isPlayable(index: number): boolean {
    const item = itemAt(index);
    return item !== undefined && item.canPlay && !state.broken.has(item.title.id);
  }

  function following(): number | null {
    const at = order.indexOf(state.index);
    const later = order.slice(at + 1).find(isPlayable);
    if (later !== undefined || !state.isRepeating) return later ?? null;
    return order.slice(0, at + 1).find(isPlayable) ?? null;
  }

  function preceding(): number | null {
    return order.slice(0, order.indexOf(state.index)).reverse().find(isPlayable) ?? null;
  }

  function change(changes: Partial<AudioState>): void {
    state = { ...state, ...changes };
    state.hasNext = following() !== null;
    for (const listener of [...listeners]) listener();
  }

  function setOrder(first: number): void {
    const all = (state.list?.items ?? []).map((_, index) => index);
    order = state.isShuffled ? [first, ...shuffled(all.filter((index) => index !== first))] : all;
  }

  function applyVolume(): void {
    for (const { audio } of [now, ahead]) {
      audio.volume = state.volume.level;
      audio.muted = state.volume.isMuted;
    }
  }

  /** The video player or another tab may have changed it. */
  function takeStoredVolume(): void {
    state = { ...state, volume: storedVolume() };
    applyVolume();
  }

  function unload(slot: Slot): void {
    // The promise is about a position to save, which tracks don't have.
    void slot.player?.close();
    slot.player = null;
    slot.state = null;
    slot.index = -1;
  }

  function load(slot: Slot, index: number, isPlaying: boolean, positionMs: number): void {
    unload(slot);
    slot.index = index;
    slot.player = createVideoPlayer(
      slot.audio,
      itemAt(index)!.title,
      (next) => {
        slot.state = next;
        if (slot === now) onChange(next);
        else if (next.phase === 'failed') onAheadFailed(next.error);
      },
      { isPlaying, positionMs },
    );
  }

  function onChange(next: VideoState): void {
    if (next.phase === 'failed') {
      onFailed(next.error, next.isPlaying);
      return;
    }
    change({
      phase: next.phase,
      // At the end, the browser says "paused" a moment before "ended".
      isPlaying: next.isPlaying || (now.audio.ended && state.isPlaying),
      isWaiting: next.isWaiting,
      positionMs: next.positionMs ?? 0,
      durationMs: next.durationMs ?? itemAt(state.index)?.durationMs ?? null,
      error: null,
    });
    if (next.phase === 'ready' && next.isPlaying && (next.positionMs ?? 0) > 0) {
      unreachableInARow = [];
      loadAhead();
    }
  }

  function loadAhead(): void {
    const { durationMs, positionMs } = state;
    if (ahead.player !== null || cannotLoadAhead) return;
    if (durationMs === null || durationMs - positionMs > LOAD_AHEAD_MS) return;
    const next = following();
    if (next !== null && next !== state.index) load(ahead, next, false, 0);
  }

  /** What was loaded may no longer be what comes next. */
  function checkAhead(): void {
    cannotLoadAhead = false;
    if (ahead.player !== null && ahead.index !== following()) unload(ahead);
  }

  function markBroken(index: number): void {
    const item = itemAt(index);
    if (item) change({ broken: new Set([...state.broken, item.title.id]) });
  }

  function onAheadFailed(error: unknown): void {
    const { index } = ahead;
    // Later: the player that reports this is still busy with it.
    queueMicrotask(() => {
      if (ahead.index !== index || ahead.state?.phase !== 'failed') return;
      unload(ahead);
      if (isAboutFile(error)) markBroken(index);
      else cannotLoadAhead = true;
    });
  }

  /** Whether to go on without the current item, whose file can't be reached. */
  function canSkipUnreachable(): boolean {
    const id = itemAt(state.index)?.title.id;
    if (id !== undefined && unreachableInARow.length + 1 < MOST_UNREACHABLE) {
      unreachableInARow.push(id);
      return true;
    }
    // It is the drive, so nothing is wrong with those that were skipped.
    const broken = new Set(state.broken);
    for (const skipped of unreachableInARow) broken.delete(skipped);
    unreachableInARow = [];
    change({ broken });
    return false;
  }

  function onFailed(error: unknown, wasPlaying: boolean): void {
    const { player } = now;
    const canSkip = isUnreachable(error) ? canSkipUnreachable() : isAboutFile(error);
    if (canSkip) markBroken(state.index);
    const next = canSkip ? following() : null;
    if (next === null) {
      change({ phase: 'failed', isPlaying: false, isWaiting: false, error });
    }
    // Later: the player that reports this is still busy with it.
    queueMicrotask(() => {
      if (now.player !== player) return;
      unload(now);
      if (next !== null) goTo(next, wasPlaying);
    });
  }

  /** Shows an item without loading it. */
  function rest(index: number, positionMs = 0): void {
    unload(now);
    unload(ahead);
    cannotLoadAhead = false;
    change({
      ...{ index, positionMs, phase: 'ready', isPlaying: false, isWaiting: false, error: null },
      durationMs: itemAt(index)?.durationMs ?? null,
    });
  }

  function goTo(index: number, isPlaying: boolean): void {
    if (!isPlaying) {
      rest(index);
      return;
    }
    cannotLoadAhead = false;
    const { player, state: loaded } = ahead;
    state = { ...state, index };
    if (ahead.index === index && player !== null && loaded !== null && loaded.phase !== 'failed') {
      [now, ahead] = [ahead, now];
      // Right away: a locked phone lets nothing start after a silence.
      player.play();
      unload(ahead);
      return;
    }
    unload(ahead);
    change({ positionMs: 0, durationMs: itemAt(index)?.durationMs ?? null });
    load(now, index, true, 0);
  }

  function onEnded(): void {
    const next = following();
    if (next !== null) goTo(next, state.isPlaying);
    // Play then starts the list again.
    else rest(order.find(isPlayable) ?? state.index);
  }

  /** Lets both start by themselves from now on, which a phone allows after a click only. */
  function unlock(): void {
    if (isUnlocked) return;
    isUnlocked = true;
    for (const { audio } of [now, ahead]) audio.load();
  }

  function play(): void {
    const item = itemAt(state.index);
    if (item === undefined) return;
    takeStoredVolume();
    if (now.player !== null) {
      now.player.play();
      return;
    }
    unlock();
    unreachableInARow = [];
    const broken = new Set(state.broken);
    broken.delete(item.title.id);
    change({ broken });
    load(now, state.index, true, state.positionMs);
  }

  function pause(): void {
    now.player?.pause();
  }

  function seek(positionMs: number): void {
    if (now.player !== null) now.player.seek(positionMs);
    else {
      const target = Math.min(Math.max(positionMs, 0), state.durationMs ?? Infinity);
      // The server takes whole numbers only, and a lock screen sends others.
      change({ positionMs: Math.round(target) });
    }
  }

  applyVolume();
  // The bar stays while a video plays, so it has to follow. There is one player
  // for as long as the page is open, so this never ends.
  onVolumeStored(() => {
    takeStoredVolume();
    change({});
  });

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    unlock,
    start(list, index) {
      const playable = list.items.flatMap(({ canPlay }, at) => (canPlay ? [at] : []));
      const first = index ?? (state.isShuffled ? shuffled(playable)[0] : playable[0]);
      const id = first === undefined ? undefined : list.items[first]?.title.id; // eslint-disable-line security/detect-object-injection -- a number of our own
      if (first === undefined || id === undefined) return;
      unlock();
      unreachableInARow = [];
      const known = state.list?.id === list.id ? [...state.broken] : [];
      const broken = new Set(known.filter((other) => other !== id));
      state = { ...state, list, index: first, broken };
      takeStoredVolume();
      setOrder(first);
      // It may belong to the list before.
      unload(ahead);
      goTo(first, true);
    },
    restore(list, index, { positionMs, durationMs, isShuffled, isRepeating }) {
      if (state.list !== null) return;
      state = { ...state, list, index, isShuffled, isRepeating };
      setOrder(index);
      rest(index, positionMs);
      if (durationMs !== null) change({ durationMs });
    },
    play,
    pause,
    toggle() {
      if (state.isPlaying) pause();
      else play();
    },
    next() {
      const next = following();
      if (next !== null) goTo(next, state.isPlaying);
    },
    previous() {
      const previous = preceding();
      if (previous === null || state.positionMs > RESTART_AFTER_MS) seek(0);
      else goTo(previous, state.isPlaying);
    },
    seek,
    setShuffled(isShuffled) {
      state = { ...state, isShuffled };
      setOrder(state.index);
      checkAhead();
      change({});
    },
    setRepeating(isRepeating) {
      state = { ...state, isRepeating };
      checkAhead();
      change({});
    },
    setVolume: storeVolume,
    stop() {
      unload(now);
      unload(ahead);
      change(EMPTY);
    },
  };
}
