import type { TvQuality } from '@mediarr/shared';
import { isUpgrade, preferredQuality } from './grade.js';
import {
  parseMovieFileQualityOrNull,
  type MovieLibraryRow,
  type MovieQualityProfileRow,
} from '../library/store.js';

/** A movie row with the quality its effective profile prefers (#593). */
export interface MovieUpgradeCandidateRow extends MovieLibraryRow {
  preferredQuality: TvQuality;
}

/**
 * Wanted-list upgrade-candidate selection (issue #37) — pure decision
 * logic, no I/O. A movie is a candidate when its graded file quality
 * ranks below the cutoff of its EFFECTIVE profile (assigned profile, else
 * the seeded default) and upgrades are allowed. The comparison runs
 * against the stored filename grade — a cutoff check, not a re-verified
 * file — and ungraded movies are never candidates: nothing is guessed.
 */
export function selectUpgradeCandidates(
  movies: MovieLibraryRow[],
  profiles: MovieQualityProfileRow[],
): MovieUpgradeCandidateRow[] {
  const byId = new Map<string, MovieQualityProfileRow>();
  let fallback: MovieQualityProfileRow | null = null;
  for (const profile of profiles) {
    byId.set(profile.id, profile);
    if (profile.isDefault) {
      fallback = profile;
    }
  }

  return movies.flatMap((movie) => {
    // Assigned profile, else the seeded default. A dangling assignment
    // (manual DB edits only — the FK normally nulls it on delete) falls
    // back to the default too, mirroring the profile-deletion semantics.
    const assigned =
      movie.qualityProfileId === null ? undefined : byId.get(movie.qualityProfileId);
    const profile = assigned ?? fallback;
    const preferred = profile === null ? null : preferredQuality(profile.qualities);
    if (profile === null || preferred === null) {
      // No usable profile at all: no cutoff to compare against.
      return [];
    }
    const quality = parseMovieFileQualityOrNull(movie.quality);
    return isUpgrade(quality, profile.qualities, profile.upgradeAllowed)
      ? [{ ...movie, preferredQuality: preferred }]
      : [];
  });
}