import { describe, expect, it } from 'vitest';
import type { MusicFileQuality, MusicQuality } from '@mediarr/shared';
import { isUpgrade, preferredQuality, profileRank, qualityRank } from './grade.js';

function quality(format: MusicFileQuality['format']): MusicFileQuality {
  return { format, bitrateKbps: null, gradedFrom: 'filename' };
}

function rank(format: MusicFileQuality['format']): number {
  const result = qualityRank({ format });
  if (result === null) {
    throw new Error('catalog quality unexpectedly unranked');
  }
  return result;
}

// Best-first allow-list, matching the #109 contract. The catalog's best
// format (flac) is deliberately NOT on it, so the "better than the
// cutoff but disallowed" case exists — mirroring the movies test's
// 2160p-bluray-above-a-1080p-profile setup.
const PROFILE_LOSSLESS: MusicQuality[] = [{ format: 'alac' }, { format: 'mp3' }];

describe('qualityRank', () => {
  it('orders the catalog best-first (smaller rank is better)', () => {
    expect(rank('flac')).toBe(0);
    expect(rank('flac')).toBeLessThan(rank('alac'));
    expect(rank('alac')).toBeLessThan(rank('wav'));
    expect(rank('wav')).toBeLessThan(rank('aiff'));
    expect(rank('aiff')).toBeLessThan(rank('mp3'));
    expect(rank('mp3')).toBeLessThan(rank('aac'));
    expect(rank('aac')).toBeLessThan(rank('opus'));
  });

  it('ranks every lossless format above every lossy one', () => {
    for (const lossless of ['flac', 'alac', 'wav', 'aiff'] as const) {
      for (const lossy of ['mp3', 'aac', 'ogg', 'opus'] as const) {
        expect(rank(lossless)).toBeLessThan(rank(lossy));
      }
    }
  });
});

describe('profileRank', () => {
  it('is the place in the profile, 0 for the first', () => {
    expect(profileRank(quality('alac'), PROFILE_LOSSLESS)).toBe(0);
    expect(profileRank(quality('mp3'), PROFILE_LOSSLESS)).toBe(1);
  });

  it('rejects a format that is not allowed', () => {
    expect(profileRank(quality('flac'), PROFILE_LOSSLESS)).toBeNull();
  });

  it('rejects ungraded and empty-profile cases', () => {
    expect(profileRank(null, PROFILE_LOSSLESS)).toBeNull();
    expect(profileRank(quality('alac'), [])).toBeNull();
  });

  it('follows the order of the profile, not of the catalog', () => {
    const worstFirst: MusicQuality[] = [...PROFILE_LOSSLESS].reverse();
    expect(profileRank(quality('mp3'), worstFirst)).toBe(0);
  });
});

describe('isUpgrade', () => {
  it('upgrades a format below the cutoff while upgrades are allowed', () => {
    expect(isUpgrade(quality('mp3'), PROFILE_LOSSLESS, true)).toBe(true);
  });

  it('does not upgrade a quality at or above the cutoff', () => {
    expect(isUpgrade(quality('alac'), PROFILE_LOSSLESS, true)).toBe(false);
    // Better than the cutoff but not on the allow-list: still no upgrade.
    expect(isUpgrade(quality('flac'), PROFILE_LOSSLESS, true)).toBe(false);
  });

  it('upgrades below-cutoff qualities that are not themselves allowed', () => {
    // Lidarr/Radarr semantics: below the cutoff means upgradeable even
    // when the exact format is disallowed (opus is not on
    // PROFILE_LOSSLESS).
    expect(isUpgrade(quality('opus'), PROFILE_LOSSLESS, true)).toBe(true);
  });

  it('never upgrades when upgrades are disallowed', () => {
    expect(isUpgrade(quality('mp3'), PROFILE_LOSSLESS, false)).toBe(false);
  });

  it('never upgrades ungraded or empty-profile cases', () => {
    expect(isUpgrade(null, PROFILE_LOSSLESS, true)).toBe(false);
    expect(isUpgrade(quality('mp3'), [], true)).toBe(false);
  });

  it('follows the order of the profile, and never goes down in quality (#763)', () => {
    const profile: MusicQuality[] = [{ format: 'wav' }, { format: 'flac' }, { format: 'mp3' }];
    expect(isUpgrade(quality('wav'), profile, true)).toBe(false);
    expect(isUpgrade(quality('mp3'), profile, true)).toBe(true);
    // The profile would rather have wav, but the library keeps the better file.
    expect(isUpgrade(quality('flac'), profile, true)).toBe(false);
    // Not allowed, and measured against the first format: above it, and below it.
    expect(isUpgrade(quality('alac'), profile, true)).toBe(false);
    expect(isUpgrade(quality('aiff'), profile, true)).toBe(true);
  });

  it('ignores bitrate for ranking — format is the only ranking input (#41)', () => {
    const withBitrate: MusicFileQuality = {
      format: 'mp3',
      bitrateKbps: 320,
      gradedFrom: 'filename',
    };
    expect(qualityRank(withBitrate)).toBe(rank('mp3'));
    expect(isUpgrade(withBitrate, PROFILE_LOSSLESS, true)).toBe(true);
  });
});

describe('preferredQuality (issue #594)', () => {
  it('is the first format of the profile', () => {
    const allowed = [{ format: 'mp3' as const }, { format: 'flac' as const }];
    expect(preferredQuality(allowed)).toEqual({ format: 'mp3' });
    expect(preferredQuality([...allowed].reverse())).toEqual({ format: 'flac' });
  });

  it('is nothing for an empty profile', () => {
    expect(preferredQuality([])).toBeNull();
  });
});
