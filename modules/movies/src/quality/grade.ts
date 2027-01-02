import { allQualities, type MovieFileQuality, type TvQuality } from '@mediarr/shared';

/**
 * Grading rules against a movie's quality profile (issue #37) — pure
 * decision logic, no I/O. Mirrors the TV module's rules (#110); the
 * modules are self-contained workspaces, so the logic is duplicated
 * deliberately. A profile's `qualities` is an allow-list whose array
 * order is the preference order, best first (#109 contract — the catalog
 * type is named TvQuality in shared, but it's the module-neutral quality
 * vocabulary); the catalog rank below is the source of truth for
 * "better", so a hand-crafted list in the wrong order still grades
 * correctly.
 */

function qualityKey(quality: Pick<TvQuality, 'resolution' | 'source'>): string {
  return `${quality.resolution}/${quality.source}`;
}

// Catalog position of each quality, best first (#109: array order is the
// preference order). Smaller rank = better quality.
const QUALITY_RANK = new Map<string, number>(
  allQualities().map((quality, index) => [qualityKey(quality), index]),
);

/** Catalog rank of a quality (smaller is better); null for unknown pairs. */
export function qualityRank(quality: TvQuality): number | null {
  return QUALITY_RANK.get(qualityKey(quality)) ?? null;
}

/**
 * Where the graded quality stands in the profile's own order, 0 for the one
 * to look for first (#763); null when it is ungraded or not allowed.
 */
export function profileRank(
  quality: MovieFileQuality | null,
  profileQualities: TvQuality[],
): number | null {
  if (quality === null) {
    return null;
  }
  const key = qualityKey(quality);
  const index = profileQualities.findIndex((allowed) => qualityKey(allowed) === key);
  return index === -1 ? null : index;
}

/** The best quality a profile allows: its cutoff, whatever order the list is in. */
export function preferredQuality(profileQualities: TvQuality[]): TvQuality | null {
  let best: { quality: TvQuality; rank: number } | null = null;
  for (const quality of profileQualities) {
    const rank = qualityRank(quality);
    if (rank !== null && (best === null || rank < best.rank)) best = { quality, rank };
  }
  return best?.quality ?? null;
}

/**
 * True when a re-download could improve the movie: upgrades are allowed
 * and a better allowed quality exists — i.e. the current quality ranks
 * strictly worse than the profile's best allowed quality (its cutoff).
 * Membership in the allow-list is NOT required: a file below the cutoff
 * is upgradeable even when its exact quality is disallowed (Radarr/Sonarr
 * semantics). Ungraded (null) qualities never upgrade — nothing is known
 * to improve on, and guesses are never made (#37).
 */
export function isUpgrade(
  quality: MovieFileQuality | null,
  profileQualities: TvQuality[],
  upgradeAllowed: boolean,
): boolean {
  const preferred = preferredQuality(profileQualities);
  if (!upgradeAllowed || quality === null || preferred === null) {
    return false;
  }
  const current = qualityRank(quality);
  const cutoff = qualityRank(preferred);
  return current !== null && cutoff !== null && current > cutoff;
}
