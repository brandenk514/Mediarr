/** How loud the players are on this device, kept between visits. */

export interface Volume {
  /** From 0 to 1. */
  level: number;
  isMuted: boolean;
}

const KEY = 'mediarr.volume';

export function storedVolume(): Volume {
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
  } catch {
    // It then counts until the page closes.
  }
}

/** On an iPhone, only the buttons on its side change the volume. */
export function canSetVolume(media: HTMLMediaElement): boolean {
  const before = media.volume;
  media.volume = before > 0.5 ? 0.25 : 0.75;
  const isChanged = media.volume !== before;
  media.volume = before;
  return isChanged;
}
