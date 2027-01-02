import { allBookQualities, type BookFileQuality, type BookQuality } from '@mediarr/shared';

/**
 * Grading rules against an author's quality profile (issue #45) — pure
 * decision logic, no I/O. Mirrors the music module's rules (#41, itself
 * the movies #37 and TV #110 rules); the modules are self-contained
 * workspaces, so the logic is duplicated deliberately. A profile's
 * `qualities` is an allow-list whose array order is the preference order,
 * best first (#109 contract); the catalog rank below is the source of
 * truth for "better", so a hand-crafted list in the wrong order still
 * grades correctly.
 *
 * Books grade on FORMAT only — no resolution concept and no bitrate
 * counterpart: the catalog rank is the format's position in
 * BOOK_QUALITY_FORMATS, the user-approved portability-first ranking
 * EPUB > PDF > AZW3 > MOBI.
 */

// Catalog position of each format, best first (smaller rank = better).
const QUALITY_RANK = new Map<string, number>(
  allBookQualities().map((quality, index) => [quality.format, index]),
);

/** Catalog rank of a quality (smaller is better); null for unknown formats. */
export function qualityRank(quality: BookFileQuality): number | null {
  return QUALITY_RANK.get(quality.format) ?? null;
}

/** The best of the grades of one book's editions; null when none is known. */
export function bestQuality(qualities: readonly BookFileQuality[]): BookFileQuality | null {
  let best: BookFileQuality | null = null;
  for (const quality of qualities) {
    if (best === null || (qualityRank(quality) ?? Infinity) < (qualityRank(best) ?? Infinity)) {
      best = quality;
    }
  }
  return best;
}

/**
 * Where the graded quality stands in the profile's own order, 0 for the one
 * to look for first (#763); null when it is ungraded or not allowed.
 */
export function profileRank(
  quality: BookFileQuality | null,
  profileQualities: BookQuality[],
): number | null {
  if (quality === null) {
    return null;
  }
  const index = profileQualities.findIndex((allowed) => allowed.format === quality.format);
  return index === -1 ? null : index;
}

/** The best format a profile allows: its cutoff, whatever order the list is in. */
export function preferredQuality(profileQualities: BookQuality[]): BookQuality | null {
  let best: { quality: BookQuality; rank: number } | null = null;
  for (const quality of profileQualities) {
    const rank = QUALITY_RANK.get(quality.format);
    if (rank !== undefined && (best === null || rank < best.rank)) best = { quality, rank };
  }
  return best?.quality ?? null;
}

/**
 * True when a re-download could improve the edition: upgrades are allowed
 * and a better allowed format exists — i.e. the current format ranks
 * strictly worse than the profile's best allowed format (its cutoff).
 * Membership in the allow-list is NOT required: a file below the cutoff
 * is upgradeable even when its exact format is disallowed (Readarr/Radarr
 * semantics). Ungraded (null) qualities never upgrade — nothing is known
 * to improve on, and guesses are never made (#45).
 */
export function isUpgrade(
  quality: BookFileQuality | null,
  profileQualities: BookQuality[],
  upgradeAllowed: boolean,
): boolean {
  const preferred = preferredQuality(profileQualities);
  if (!upgradeAllowed || quality === null || preferred === null) {
    return false;
  }
  const current = qualityRank(quality);
  const cutoff = QUALITY_RANK.get(preferred.format);
  return current !== null && cutoff !== undefined && current > cutoff;
}
