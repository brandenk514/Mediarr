import type { MusicQuality } from '@mediarr/shared';
import { isUpgrade, preferredQuality } from './grade.js';
import {
  parseMusicFileQualityOrNull,
  type MusicQualityProfileRow,
  type MusicTrackCandidateRow,
} from '../library/store.js';

/** A track row with the format its artist's profile prefers (#594). */
export interface MusicUpgradeCandidateRow extends MusicTrackCandidateRow {
  preferredQuality: MusicQuality;
}

/**
 * Wanted-list upgrade-candidate selection (issue #41) — pure decision
 * logic, no I/O. A track is a candidate when its graded file quality
 * ranks below the cutoff of its artist's EFFECTIVE profile (assigned
 * profile, else the seeded default) and upgrades are allowed. The
 * comparison runs against the stored filename grade — a cutoff check, not
 * a re-verified file — and ungraded tracks are never candidates: nothing
 * is guessed.
 */
export function selectMusicUpgradeCandidates(
  tracks: MusicTrackCandidateRow[],
  profiles: MusicQualityProfileRow[],
): MusicUpgradeCandidateRow[] {
  const byId = new Map<string, MusicQualityProfileRow>();
  let fallback: MusicQualityProfileRow | null = null;
  for (const profile of profiles) {
    byId.set(profile.id, profile);
    if (profile.isDefault) {
      fallback = profile;
    }
  }

  return tracks.flatMap((track) => {
    // Assigned profile, else the seeded default. A dangling assignment
    // (manual DB edits only — the FK normally nulls it on delete) falls
    // back to the default too, mirroring the profile-deletion semantics.
    const assigned =
      track.artistQualityProfileId === null
        ? undefined
        : byId.get(track.artistQualityProfileId);
    const profile = assigned ?? fallback;
    const preferred = profile === null ? null : preferredQuality(profile.qualities);
    if (profile === null || preferred === null) {
      // No usable profile at all: no cutoff to compare against.
      return [];
    }
    const quality = parseMusicFileQualityOrNull(track.quality);
    return isUpgrade(quality, profile.qualities, profile.upgradeAllowed)
      ? [{ ...track, preferredQuality: preferred }]
      : [];
  });
}