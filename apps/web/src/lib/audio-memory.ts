import type { AudioPlayer } from './audio-player';

/** What was playing on this device (#613), so that a reload brings the bar back. */

const KEY = 'mediarr.audio';
const SAVE_EVERY_MS = 5_000;

export interface RememberedAudio {
  /** Someone else may sign in next. */
  userId: string;
  list: { type: 'album'; id: string };
  itemId: string;
  positionMs: number;
  durationMs: number | null;
  isShuffled: boolean;
  isRepeating: boolean;
}

export function rememberedAudio(userId: string): RememberedAudio | null {
  try {
    const found = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<RememberedAudio>;
    const { list, itemId, positionMs, durationMs } = found;
    const isOwn = found.userId === userId;
    if (isOwn && list?.type === 'album' && typeof itemId === 'string') {
      return {
        ...{ userId, list, itemId },
        positionMs: typeof positionMs === 'number' && positionMs >= 0 ? positionMs : 0,
        durationMs: typeof durationMs === 'number' && durationMs > 0 ? durationMs : null,
        isShuffled: found.isShuffled === true,
        isRepeating: found.isRepeating === true,
      };
    }
  } catch {
    // Storage is off, or holds something else.
  }
  return null;
}

export function forgetAudio(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage is off, so there is nothing.
  }
}

/** Keeps what the player does, until the returned function is called. */
export function rememberAudio(player: AudioPlayer, userId: string): () => void {
  let last = player.getState();
  let savedAt = 0;

  function save(): void {
    const { list, index, positionMs, durationMs, isShuffled, isRepeating } = player.getState();
    const item = list?.items[index]; // eslint-disable-line security/detect-object-injection -- a number of our own
    if (!list || item === undefined) return;
    savedAt = Date.now();
    const { type, id } = list;
    const remembered: RememberedAudio = {
      ...{ userId, list: { type, id }, itemId: item.title.id },
      ...{ positionMs, durationMs, isShuffled, isRepeating },
    };
    try {
      localStorage.setItem(KEY, JSON.stringify(remembered));
    } catch {
      // The next visit then starts without it.
    }
  }

  const unsubscribe = player.subscribe(() => {
    const before = last;
    last = player.getState();
    if (last.list === null) {
      if (before.list !== null) forgetAudio();
      return;
    }
    const isSame =
      last.list === before.list &&
      last.index === before.index &&
      last.isPlaying === before.isPlaying &&
      last.isShuffled === before.isShuffled &&
      last.isRepeating === before.isRepeating;
    if (!isSame || Date.now() - savedAt >= SAVE_EVERY_MS) save();
  });
  window.addEventListener('pagehide', save);
  return () => {
    unsubscribe();
    window.removeEventListener('pagehide', save);
  };
}
