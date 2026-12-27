import type { MusicFileQuality } from '@mediarr/shared';

/**
 * Pure display text for the Music pages (issue #42), kept out of
 * the components so the text is unit-testable — the music counterpart of
 * movie-helpers.ts. Music grades on format (#41): badges show the format
 * and append an explicitly-parsed bitrate only when one exists.
 */

/** Catalog label for a format — the profile allow-list chips reuse it. */
export function musicFormatLabel(format: string): string {
  return format.toUpperCase();
}

/**
 * Badge text for a graded track quality (issue #42): "FLAC", or
 * "MP3 · 320kbps" when the bitrate was explicitly parsed. Ungraded rows
 * (null) render no badge rather than a placeholder — the never-guessed
 * rule the module pins (#41).
 */
export function musicQualityBadgeText(quality: MusicFileQuality | null): string | null {
  if (quality === null) {
    return null;
  }
  const label = musicFormatLabel(quality.format);
  return quality.bitrateKbps === null ? label : `${label} · ${quality.bitrateKbps}kbps`;
}

/** Track playback duration for rows; null renders an em dash. */
export function formatTrackDuration(durationMs: number | null): string {
  if (durationMs === null) {
    return '—';
  }
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
