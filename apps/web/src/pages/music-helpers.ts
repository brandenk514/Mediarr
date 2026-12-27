import type { MusicFileQuality, MusicWantedTrackDto } from '@mediarr/shared';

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

/**
 * Physical position label for a track row (issue #42): "05", or "2-07"
 * inside a multi-disc release. Tracks without an established position
 * render an em dash — never a guess (#41's lenient track numbers).
 */
export function trackPositionLabel(discNumber: number, trackNumber: number | null): string {
  if (trackNumber === null) {
    return '—';
  }
  const position = String(trackNumber).padStart(2, '0');
  return discNumber > 1 ? `${discNumber}-${position}` : position;
}

/**
 * Wanted-row track label (issue #42): position + title, or the title
 * alone for unnumbered tracks. Track titles are nullable — the row still
 * names its album (the link), so "Unknown title" stays informative.
 */
export function wantedTrackLabel(
  track: Pick<MusicWantedTrackDto, 'discNumber' | 'trackNumber' | 'title'>,
): string {
  const title = track.title ?? 'Unknown title';
  if (track.trackNumber === null) {
    return title;
  }
  const position = trackPositionLabel(track.discNumber, track.trackNumber);
  return `${position} · ${title}`;
}
