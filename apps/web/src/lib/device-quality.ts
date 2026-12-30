/** The highest picture that the user wants on this device, kept between visits (#609). */

const KEY = 'mediarr.maxHeight';

/** Null for the best that makes sense. */
export function storedMaxHeight(): number | null {
  try {
    const height = Number(localStorage.getItem(KEY));
    return Number.isInteger(height) && height > 0 && height <= 10_000 ? height : null;
  } catch {
    // Storage is off.
    return null;
  }
}

export function storeMaxHeight(height: number | null): void {
  try {
    if (height === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(height));
  } catch {
    // It then counts until the player closes.
  }
}
