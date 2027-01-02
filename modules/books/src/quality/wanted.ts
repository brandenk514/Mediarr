import type { BookFileQuality, BookQuality } from '@mediarr/shared';
import { isUpgrade, preferredQuality } from './grade.js';
import {
  parseBookFileQualityOrNull,
  type BookEditionCandidateRow,
  type BookQualityProfileRow,
} from '../library/store.js';

/** An edition row with the format its author's profile prefers (#594). */
export interface BookUpgradeCandidateRow extends BookEditionCandidateRow {
  preferredQuality: BookQuality;
}

/**
 * Wanted-list upgrade-candidate selection (issue #45) — pure decision
 * logic, no I/O. An edition is a candidate when its graded file quality
 * ranks below the cutoff of its author's EFFECTIVE profile (assigned
 * profile, else the seeded default) and upgrades are allowed. The
 * comparison runs against the stored filename grade — a cutoff check, not
 * a re-verified file — and ungraded editions are never candidates:
 * nothing is guessed.
 *
 * A book is judged by its best edition (#595): an upgrade lands next to the
 * old edition, which stays, and must not be offered again because of it.
 */
export function selectBookUpgradeCandidates(
  editions: BookEditionCandidateRow[],
  profiles: BookQualityProfileRow[],
): BookUpgradeCandidateRow[] {
  const byId = new Map<string, BookQualityProfileRow>();
  let fallback: BookQualityProfileRow | null = null;
  for (const profile of profiles) {
    byId.set(profile.id, profile);
    if (profile.isDefault) {
      fallback = profile;
    }
  }

  const grades = new Map<string, BookFileQuality[]>();
  for (const { bookId, quality: stored } of editions) {
    const quality = parseBookFileQualityOrNull(stored);
    if (quality !== null) grades.set(bookId, [...(grades.get(bookId) ?? []), quality]);
  }

  return editions.flatMap((edition) => {
    // Assigned profile, else the seeded default. A dangling assignment
    // (manual DB edits only — the FK normally nulls it on delete) falls
    // back to the default too, mirroring the profile-deletion semantics.
    const assigned =
      edition.authorQualityProfileId === null
        ? undefined
        : byId.get(edition.authorQualityProfileId);
    const profile = assigned ?? fallback;
    const preferred = profile === null ? null : preferredQuality(profile.qualities);
    if (profile === null || preferred === null) {
      // No usable profile at all: no cutoff to compare against.
      return [];
    }
    // An upgrade leaves the other editions in place, so it must improve on all.
    const editionGrades = grades.get(edition.bookId) ?? [];
    return parseBookFileQualityOrNull(edition.quality) !== null &&
      editionGrades.every((grade) =>
        isUpgrade(grade, profile.qualities, profile.upgradeAllowed),
      )
      ? [{ ...edition, preferredQuality: preferred }]
      : [];
  });
}
