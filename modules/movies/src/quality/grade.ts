import { allQualities, type MovieFileQuality, type TvQuality } from '@mediarr/shared';

/**
 * Grading rules against a movie's quality profile (issue #37) — pure
 * decision logic, no I/O. Mirrors the TV module's rules (#110); the
 * modules are self-contained workspaces, so the logic is duplicated
 * deliberately. A profile's `qualities` is an allow-list whose array
 * order is the preference order, best first (#109 contract — the catalog
 * type is named TvQuality in shared, but it's the module-neutral quality
 * vocabulary), and decides which release to take (#763). The catalog rank
 * below compares files with each other, whatever their profile.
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
  quality: TvQuality | null,
  profileQualities: TvQuality[],
): number | null {
  if (quality === null) {
    return null;
  }
  const key = qualityKey(quality);
  const index = profileQualities.findIndex((allowed) => qualityKey(allowed) === key);
  return index === -1 ? null : index;
}

/** The quality a profile asks for first: its cutoff. */
export function preferredQuality(profileQualities: TvQuality[]): TvQuality | null {
  return profileQualities[0] ?? null;
}

/**
 * Whether a file of the candidate quality would improve on the current one
 * (#763): the profile puts it first, and it is better by the catalog too. The
 * import ranks files by the catalog, so it would not use a worse one. A
 * current quality that the profile doesn't allow is measured against the
 * cutoff: below it anything better helps, at or above it nothing does.
 */
export function improvesOn(
  candidate: TvQuality,
  current: TvQuality,
  profileQualities: TvQuality[],
): boolean {
  const cutoff = preferredQuality(profileQualities);
  const cutoffRank = cutoff && qualityRank(cutoff);
  const candidateRank = qualityRank(candidate);
  const currentRank = qualityRank(current);
  const candidatePlace = profileRank(candidate, profileQualities);
  if (
    cutoffRank === null ||
    candidateRank === null ||
    currentRank === null ||
    candidatePlace === null ||
    candidateRank >= currentRank
  ) {
    return false;
  }
  const currentPlace = profileRank(current, profileQualities);
  return currentPlace === null ? currentRank > cutoffRank : candidatePlace < currentPlace;
}

/**
 * True when a re-download could improve the movie: upgrades are allowed
 * and the profile allows a quality that improves on the current one.
 * Membership in the allow-list is NOT required: a file below the cutoff is
 * upgradeable even when its exact quality is disallowed (Radarr/Sonarr semantics).
 * Ungraded (null) qualities never upgrade — nothing is known to improve on,
 * and guesses are never made (#37).
 */
export function isUpgrade(
  quality: MovieFileQuality | null,
  profileQualities: TvQuality[],
  upgradeAllowed: boolean,
): boolean {
  return (
    upgradeAllowed &&
    quality !== null &&
    profileQualities.some((candidate) => improvesOn(candidate, quality, profileQualities))
  );
}
