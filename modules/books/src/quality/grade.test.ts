import { describe, expect, it } from 'vitest';
import type { BookFileQuality, BookQuality } from '@mediarr/shared';
import { isUpgrade, preferredQuality, profileRank, qualityRank } from './grade.js';

function quality(format: BookFileQuality['format']): BookFileQuality {
  return { format, gradedFrom: 'filename' };
}

function rank(format: BookFileQuality['format']): number {
  const result = qualityRank({ format });
  if (result === null) {
    throw new Error('catalog quality unexpectedly unranked');
  }
  return result;
}

// Best-first allow-list, matching the #109 contract. The catalog's best
// format (epub) is deliberately NOT on it, so the "better than the
// cutoff but disallowed" case exists — mirroring the music test's
// flac-above-an-alac-mp3-profile setup (#41).
const PROFILE_READER: BookQuality[] = [{ format: 'pdf' }, { format: 'azw3' }];

describe('qualityRank', () => {
  // The catalog order is the user-approved portability-first ranking
  // (2026-12-16, #45): open reflowable standard first, universal
  // fixed-layout PDF second, modern Kindle AZW3 third, legacy MOBI last.
  // Pin the full chain here so an accidental vocabulary reorder fails
  // the suite (smaller rank = better).
  it('orders the catalog best-first (smaller rank is better)', () => {
    expect(rank('epub')).toBe(0);
    expect(rank('epub')).toBeLessThan(rank('pdf'));
    expect(rank('pdf')).toBeLessThan(rank('azw3'));
    expect(rank('azw3')).toBeLessThan(rank('mobi'));
  });
});

describe('profileRank', () => {
  it('is the place in the profile, 0 for the first', () => {
    expect(profileRank(quality('pdf'), PROFILE_READER)).toBe(0);
    expect(profileRank(quality('azw3'), PROFILE_READER)).toBe(1);
  });

  it('rejects a format that is not allowed', () => {
    expect(profileRank(quality('epub'), PROFILE_READER)).toBeNull();
    expect(profileRank(quality('mobi'), PROFILE_READER)).toBeNull();
  });

  it('rejects ungraded and empty-profile cases', () => {
    expect(profileRank(null, PROFILE_READER)).toBeNull();
    expect(profileRank(quality('pdf'), [])).toBeNull();
  });

  it('follows the order of the profile, not of the catalog', () => {
    const worstFirst: BookQuality[] = [...PROFILE_READER].reverse();
    expect(profileRank(quality('azw3'), worstFirst)).toBe(0);
  });
});

describe('isUpgrade', () => {
  it('upgrades a format below the cutoff while upgrades are allowed', () => {
    expect(isUpgrade(quality('mobi'), PROFILE_READER, true)).toBe(true);
  });

  it('does not upgrade a quality at or above the cutoff', () => {
    expect(isUpgrade(quality('pdf'), PROFILE_READER, true)).toBe(false);
    // Better than the cutoff but not on the allow-list: still no upgrade.
    expect(isUpgrade(quality('epub'), PROFILE_READER, true)).toBe(false);
  });

  it('upgrades below-cutoff qualities that are not themselves allowed', () => {
    // Readarr/Radarr semantics: below the cutoff means upgradeable even
    // when the exact format is disallowed (mobi is not on
    // PROFILE_READER).
    expect(isUpgrade(quality('mobi'), PROFILE_READER, true)).toBe(true);
  });

  it('never upgrades when upgrades are disallowed', () => {
    expect(isUpgrade(quality('mobi'), PROFILE_READER, false)).toBe(false);
  });

  it('never upgrades ungraded or empty-profile cases', () => {
    expect(isUpgrade(null, PROFILE_READER, true)).toBe(false);
    expect(isUpgrade(quality('mobi'), [], true)).toBe(false);
  });

  it('follows the order of the profile, and never goes down in quality (#763)', () => {
    const profile: BookQuality[] = [{ format: 'azw3' }, { format: 'epub' }, { format: 'mobi' }];
    expect(isUpgrade(quality('azw3'), profile, true)).toBe(false);
    expect(isUpgrade(quality('mobi'), profile, true)).toBe(true);
    // The profile would rather have azw3, but the library keeps the better file.
    expect(isUpgrade(quality('epub'), profile, true)).toBe(false);
    // Not allowed, and better than the first format.
    expect(isUpgrade(quality('pdf'), profile, true)).toBe(false);
  });
});

describe('preferredQuality (issue #594)', () => {
  it('is the first format of the profile', () => {
    const allowed = [{ format: 'mobi' as const }, { format: 'epub' as const }];
    expect(preferredQuality(allowed)).toEqual({ format: 'mobi' });
    expect(preferredQuality([...allowed].reverse())).toEqual({ format: 'epub' });
  });

  it('is nothing for an empty profile', () => {
    expect(preferredQuality([])).toBeNull();
  });
});
