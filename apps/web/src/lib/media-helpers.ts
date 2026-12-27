import type { TvQuality } from '@mediarr/shared';

/**
 * Media-neutral UI helpers shared across module pages (issue #38): the
 * quality badge and the release size serve every media type, so they live here
 * instead of in tv-helpers.ts. Module-specific logic (calendar windows,
 * series flows, movie flows) stays in the pages' own helper modules.
 */

/**
 * Badge text for a graded quality (issue #112): "1080p · web". Accepts the
 * bare catalog pair too, so profile chips reuse it; ungraded rows (null)
 * render no badge rather than a placeholder. MovieFileQuality extends the
 * catalog pair, so graded movie qualities pass through as well.
 */
export function qualityBadgeText(quality: TvQuality | null): string | null {
  return quality === null ? null : `${quality.resolution} · ${quality.source}`;
}

/** The letter for the poster fallback tile (#124): first character, uppercased. */
export function posterInitial(title: string): string {
  const first = title.trim().charAt(0);
  return first === '' ? '?' : first.toUpperCase();
}

/** "Needs identify" pill text (#124): null once the row has a provider id. */
export function needsIdentifyLabel(tmdbId: number | null): string | null {
  return tmdbId === null ? 'Needs identify' : null;
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * Human-readable release size (issue #140): binary units, one decimal above
 * bytes.
 */
export function formatReleaseSize(size: number): string {
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const label = SIZE_UNITS[unit] ?? 'TB';
  return unit === 0 ? `${size} ${label}` : `${value.toFixed(1)} ${label}`;
}
