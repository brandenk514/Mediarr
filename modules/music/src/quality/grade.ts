import { allMusicQualities, type MusicFileQuality, type MusicQuality } from '@mediarr/shared';

/**
 * Grading rules against an artist's quality profile (issue #41) — pure
 * decision logic, no I/O. Mirrors the movies module's rules (#37, itself
 * the TV #110 rules); the modules are self-contained workspaces, so the
 * logic is duplicated deliberately. A profile's `qualities` is an
 * allow-list whose array order is the preference order, best first (#109
 * contract), and decides which release to take (#763). The catalog rank below
 * compares files with each other, whatever their profile.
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
export function qualityRank(quality: MusicQuality): number | null {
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
  quality: MusicQuality | null,
  profileQualities: MusicQuality[],
): number | null {
  if (quality === null) {
    return null;
  }
  const index = profileQualities.findIndex((allowed) => allowed.format === quality.format);
  return index === -1 ? null : index;
}

/** The format a profile asks for first: its cutoff. */
export function preferredQuality(profileQualities: MusicQuality[]): MusicQuality | null {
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
  candidate: MusicQuality,
  current: MusicQuality,
  profileQualities: MusicQuality[],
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
 * True when a re-download could improve the track: upgrades are allowed
 * and the profile allows a format that improves on the current one.
 * Membership in the allow-list is NOT required: a file below the cutoff is
 * upgradeable even when its exact format is disallowed (Lidarr/Radarr semantics).
 * Ungraded (null) qualities never upgrade — nothing is known to improve on,
 * and guesses are never made (#41).
 */
export function isUpgrade(
  quality: MusicFileQuality | null,
  profileQualities: MusicQuality[],
  upgradeAllowed: boolean,
): boolean {
  return (
    upgradeAllowed &&
    quality !== null &&
    profileQualities.some((candidate) => improvesOn(candidate, quality, profileQualities))
  );
}
