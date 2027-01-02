import { describe, expect, it } from 'vitest';
import type { MovieFileQuality, TvQuality } from '@mediarr/shared';
import { isUpgrade, preferredQuality, profileRank, qualityRank } from './grade.js';

function quality(
  resolution: TvQuality['resolution'],
  source: TvQuality['source'],
): MovieFileQuality {
  return { resolution, source, gradedFrom: 'filename' };
}

function rank(value: TvQuality['resolution'], source: TvQuality['source']): number {
  const result = qualityRank({ resolution: value, source });
  if (result === null) {
    throw new Error('catalog quality unexpectedly unranked');
  }
  return result;
}

// Best-first allow-list, matching the #109 contract.
const PROFILE_1080: TvQuality[] = [
  { resolution: '1080p', source: 'web' },
  { resolution: '720p', source: 'web' },
];

describe('qualityRank', () => {
  it('orders the catalog best-first (smaller rank is better)', () => {
    expect(rank('2160p', 'bluray')).toBe(0);
    expect(rank('2160p', 'bluray')).toBeLessThan(rank('1080p', 'bluray'));
    expect(rank('1080p', 'bluray')).toBeLessThan(rank('1080p', 'web'));
    expect(rank('1080p', 'web')).toBeLessThan(rank('1080p', 'hdtv'));
    expect(rank('1080p', 'hdtv')).toBeLessThan(rank('1080p', 'dvd'));
    expect(rank('1080p', 'dvd')).toBeLessThan(rank('720p', 'bluray'));
    expect(rank('720p', 'bluray')).toBeLessThan(rank('480p', 'dvd'));
  });
});

describe('profileRank', () => {
  it('is the place in the profile, 0 for the first', () => {
    expect(profileRank(quality('1080p', 'web'), PROFILE_1080)).toBe(0);
    expect(profileRank(quality('720p', 'web'), PROFILE_1080)).toBe(1);
  });

  it('rejects a same-resolution quality from a disallowed source', () => {
    expect(profileRank(quality('1080p', 'bluray'), PROFILE_1080)).toBeNull();
  });

  it('rejects ungraded and empty-profile cases', () => {
    expect(profileRank(null, PROFILE_1080)).toBeNull();
    expect(profileRank(quality('1080p', 'web'), [])).toBeNull();
  });

  it('follows the order of the profile, not of the catalog', () => {
    const worstFirst: TvQuality[] = [...PROFILE_1080].reverse();
    expect(profileRank(quality('720p', 'web'), worstFirst)).toBe(0);
  });
});

describe('preferredQuality', () => {
  it('is the first quality of the profile', () => {
    expect(preferredQuality(PROFILE_1080)).toEqual({ resolution: '1080p', source: 'web' });
    expect(preferredQuality([...PROFILE_1080].reverse())).toEqual({ resolution: '720p', source: 'web' });
    expect(preferredQuality([])).toBeNull();
  });
});

describe('isUpgrade', () => {
  it('upgrades a quality below the cutoff while upgrades are allowed', () => {
    expect(isUpgrade(quality('720p', 'web'), PROFILE_1080, true)).toBe(true);
  });

  it('does not upgrade a quality at or above the cutoff', () => {
    expect(isUpgrade(quality('1080p', 'web'), PROFILE_1080, true)).toBe(false);
    // Better than the cutoff but not on the allow-list: still no upgrade.
    expect(isUpgrade(quality('2160p', 'bluray'), PROFILE_1080, true)).toBe(false);
  });

  it('upgrades below-cutoff qualities that are not themselves allowed', () => {
    // Radarr/Sonarr semantics: below the cutoff means upgradeable even
    // when the exact quality is disallowed (1080p bluray is not on
    // PROFILE_1080).
    expect(isUpgrade(quality('480p', 'bluray'), PROFILE_1080, true)).toBe(true);
  });

  it('never upgrades when upgrades are disallowed', () => {
    expect(isUpgrade(quality('720p', 'web'), PROFILE_1080, false)).toBe(false);
  });

  it('never upgrades ungraded or empty-profile cases', () => {
    expect(isUpgrade(null, PROFILE_1080, true)).toBe(false);
    expect(isUpgrade(quality('720p', 'web'), [], true)).toBe(false);
  });

  it('follows the order of the profile, and never goes down in quality (#763)', () => {
    const profile: TvQuality[] = [
      { resolution: '1080p', source: 'web' },
      { resolution: '2160p', source: 'web' },
      { resolution: '720p', source: 'web' },
    ];
    expect(isUpgrade(quality('1080p', 'web'), profile, true)).toBe(false);
    expect(isUpgrade(quality('720p', 'web'), profile, true)).toBe(true);
    // The profile would rather have 1080p, but the library keeps the better file.
    expect(isUpgrade(quality('2160p', 'web'), profile, true)).toBe(false);
    // Not allowed, and measured against the first quality: above it, and below it.
    expect(isUpgrade(quality('1080p', 'bluray'), profile, true)).toBe(false);
    expect(isUpgrade(quality('1080p', 'hdtv'), profile, true)).toBe(true);
  });
});