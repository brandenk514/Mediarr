import { allMusicQualities, type MusicFileQuality, type MusicQuality } from '@mediarr/shared';

/**
 * Grading rules against an artist's quality profile (issue #41) — pure
 * decision logic, no I/O. Mirrors the movies module's rules (#37, itself
 * the TV #110 rules); the modules are self-contained workspaces, so the
 * logic is duplicated deliberately. A profile's `qualities` is an
 * allow-list whose array order is the preference order, best first (#109
 * contract); the catalog rank below is the source of truth for "better",
 * so a hand-crafted list in the wrong order still grades correctly.
 *
 * Music grades on FORMAT only (no resolution concept): the catalog rank
 * is the format's position in MUSIC_QUALITY_FORMATS. bitrateKbps is
 * recorded by the grader but is not a ranking input — filenames rarely
 * carry it, and comparing bitrates across formats would be a guess.
 */

// Catalog position of each format, best first (smaller rank = better).
const QUALITY_RANK = new Map<string, number>(
  allMusicQualities().map((quality, index) => [quality.format, index]),
);

/** Catalog rank of a quality (smaller is better); null for unknown formats. */
export function qualityRank(quality: MusicFileQuality): number | null {
  return QUALITY_RANK.get(quality.format) ?? null;
}

/** Whether the grade beats the other; an ungraded file beats nothing. */
export function isBetterQuality(a: MusicFileQuality | null, b: MusicFileQuality | null): boolean {
  const rank = a === null ? null : qualityRank(a);
  const other = b === null ? null : qualityRank(b);
  return rank !== null && (other === null || rank < other);
}

/**
 * Where the graded quality stands in the profile's own order, 0 for the one
 * to look for first (#763); null when it is ungraded or not allowed.
 */
export function profileRank(
  quality: MusicFileQuality | null,
  profileQualities: MusicQuality[],
): number | null {
  if (quality === null) {
    return null;
  }
  const index = profileQualities.findIndex((allowed) => allowed.format === quality.format);
  return index === -1 ? null : index;
}

/** The best format a profile allows: its cutoff, whatever order the list is in. */
export function preferredQuality(profileQualities: MusicQuality[]): MusicQuality | null {
  let best: { quality: MusicQuality; rank: number } | null = null;
  for (const quality of profileQualities) {
    const rank = QUALITY_RANK.get(quality.format);
    if (rank !== undefined && (best === null || rank < best.rank)) best = { quality, rank };
  }
  return best?.quality ?? null;
}

/**
 * True when a re-download could improve the track: upgrades are allowed
 * and a better allowed format exists — i.e. the current format ranks
 * strictly worse than the profile's best allowed format (its cutoff).
 * Membership in the allow-list is NOT required: a file below the cutoff
 * is upgradeable even when its exact format is disallowed (Lidarr/Radarr
 * semantics). Ungraded (null) qualities never upgrade — nothing is known
 * to improve on, and guesses are never made (#41).
 */
export function isUpgrade(
  quality: MusicFileQuality | null,
  profileQualities: MusicQuality[],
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
