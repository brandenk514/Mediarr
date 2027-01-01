/** How loud the players are on this device, kept between visits. */

export interface Volume {
  /** From 0 to 1. */
  level: number;
  isMuted: boolean;
}

const KEY = 'mediarr.volume';
/** What could not be stored. It then counts until the page closes. */
let unsaved: Volume | null = null;
const listeners = new Set<() => void>();

export function storedVolume(): Volume {
  if (unsaved !== null) return unsaved;
  try {
    const { level, isMuted } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Volume>;
    if (typeof level === 'number' && level >= 0 && level <= 1) {
      return { level, isMuted: isMuted === true };
    }
  } catch {
    // Storage is off, or holds something else.
  }
  return { level: 1, isMuted: false };
}

export function storeVolume(volume: Volume): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(volume));
    unsaved = null;
  } catch {
    unsaved = volume;
  }
  for (const listener of listeners) listener();
}

/** Calls the listener after every `storeVolume`, until the returned function is called. */
export function onVolumeStored(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** On an iPhone, only the buttons on its side change the volume. */
export function canSetVolume(media: HTMLMediaElement): boolean {
  const before = media.volume;
  media.volume = before > 0.5 ? 0.25 : 0.75;
  const isChanged = media.volume !== before;
  media.volume = before;
  return isChanged;
}
