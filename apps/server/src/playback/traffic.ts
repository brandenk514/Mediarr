/** The router ignores case and a trailing slash as well. */
const PLAYBACK_TRAFFIC =
  /^\/api\/v1\/playback\/sessions\/[^/?]+\/(?:stream|keep-alive)\/?(?:\?|$)/i;

/**
 * The requests a player makes over and over (issue #606). One film is many
 * range requests, and each can last as long as the film: they would flood the
 * request log, and ruin the latency figures of the system stats (#266).
 */
export function isPlaybackTraffic(url: string): boolean {
  return PLAYBACK_TRAFFIC.test(url);
}
