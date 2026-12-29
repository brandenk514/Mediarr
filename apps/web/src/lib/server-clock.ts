/**
 * The server ignores progress that is older than what it has (#607), and other
 * devices tell it their own time. So a device whose clock is wrong goes by the
 * server's, which every answer carries.
 */

/** The header counts in whole seconds, and an answer takes a moment. */
const TOLERANCE_MS = 5_000;

let offsetMs = 0;
let lastMs = 0;

/** `date` is the `Date` header of an answer that just came in. */
export function noteServerDate(date: string | null | undefined): void {
  const serverMs = Date.parse(date ?? '');
  if (Number.isNaN(serverMs)) return;
  const difference = serverMs - Date.now();
  offsetMs = Math.abs(difference) > TOLERANCE_MS ? difference : 0;
}

/** The time for something that happens now. Each call gives a later one. */
export function recordedNow(): string {
  lastMs = Math.max(lastMs + 1, Date.now() + offsetMs);
  return new Date(lastMs).toISOString();
}
