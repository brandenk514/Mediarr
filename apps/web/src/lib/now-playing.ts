/**
 * Only one thing plays at a time: starting a video pauses the music (#608).
 * Every player of Mediarr calls `takeOver` whenever it starts to play. Music does
 * so before it has loaded, or it would start later and stop a video.
 */

let pauseCurrent: (() => void) | null = null;

/** `pause` stops the caller when something else starts. Pass the same function each time. */
export function takeOver(pause: () => void): void {
  if (pauseCurrent !== pause) pauseCurrent?.();
  pauseCurrent = pause;
}

/** For a player that closes. */
export function release(pause: () => void): void {
  if (pauseCurrent === pause) pauseCurrent = null;
}
