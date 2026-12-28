import type { BookFileQuality } from '@mediarr/shared';

/**
 * Pure display text for the Books pages
 * (issues #46/#192), kept out of the components so the logic is
 * unit-testable — the books counterpart of music-helpers.ts. Books grade
 * on format (#45): badges show the format; there is no bitrate concept
 * (that is music-only).
 */

/** Catalog label for a format — the profile allow-list chips reuse it. */
export function bookFormatLabel(format: string): string {
  return format.toUpperCase();
}

/**
 * Badge text for a graded edition quality (issue #46): "EPUB". Ungraded
 * rows (null) render no badge rather than a placeholder — the
 * never-guessed rule the module pins (#45).
 */
export function bookQualityBadgeText(quality: BookFileQuality | null): string | null {
  return quality === null ? null : bookFormatLabel(quality.format);
}
