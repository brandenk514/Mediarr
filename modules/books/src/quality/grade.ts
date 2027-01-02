import { allBookQualities, type BookFileQuality, type BookQuality } from '@mediarr/shared';

/**
 * Grading rules against an author's quality profile (issue #45) — pure
 * decision logic, no I/O. Mirrors the music module's rules (#41, itself
 * the movies #37 and TV #110 rules); the modules are self-contained
 * workspaces, so the logic is duplicated deliberately. A profile's
 * `qualities` is an allow-list whose array order is the preference order,
 * best first (#109 contract), and decides which release to take (#763). The
 * catalog rank below compares files with each other, whatever their profile.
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
export function qualityRank(quality: BookQuality): number | null {
  return QUALITY_RANK.get(quality.format) ?? null;
}

/**
 * Where the graded quality stands in the profile's own order, 0 for the one
 * to look for first (#763); null when it is ungraded or not allowed.
 */
export function profileRank(
  quality: BookQuality | null,
  profileQualities: BookQuality[],
): number | null {
  if (quality === null) {
    return null;
  }
  const index = profileQualities.findIndex((allowed) => allowed.format === quality.format);
  return index === -1 ? null : index;
}

/** The format a profile asks for first: its cutoff. */
export function preferredQuality(profileQualities: BookQuality[]): BookQuality | null {
  return profileQualities[0] ?? null;
}

/**
 * Whether a file of the candidate format would improve on the current one
 * (#763): the profile puts it first, and it is better by the catalog too. The
 * import ranks files by the catalog, so it would not use a worse one. A
 * current format that the profile doesn't allow is measured against the
 * cutoff: below it anything better helps, at or above it nothing does.
 */
export function improvesOn(
  candidate: BookQuality,
  current: BookQuality,
  profileQualities: BookQuality[],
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
 * True when a re-download could improve the edition: upgrades are allowed
 * and the profile allows a format that improves on the current one.
 * Membership in the allow-list is NOT required: a file below the cutoff is
 * upgradeable even when its exact format is disallowed (Readarr/Radarr semantics).
 * Ungraded (null) qualities never upgrade — nothing is known to improve on,
 * and guesses are never made (#45).
 */
export function isUpgrade(
  quality: BookFileQuality | null,
  profileQualities: BookQuality[],
  upgradeAllowed: boolean,
): boolean {
  return (
    upgradeAllowed &&
    quality !== null &&
    profileQualities.some((candidate) => improvesOn(candidate, quality, profileQualities))
  );
}
