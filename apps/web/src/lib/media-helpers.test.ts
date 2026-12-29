import { describe, expect, it } from 'vitest';
import { formatReleaseSize, qualityBadgeText } from './media-helpers';

describe('qualityBadgeText (issue #112)', () => {
  it('renders a graded quality as "resolution · source"', () => {
    expect(qualityBadgeText({ resolution: '2160p', source: 'bluray' })).toBe('2160p · bluray');
  });

  it('renders nothing for ungraded episodes', () => {
    expect(qualityBadgeText(null)).toBeNull();
  });
});

describe('formatReleaseSize', () => {
  it('uses binary units', () => {
    expect(formatReleaseSize(0)).toBe('0 B');
    expect(formatReleaseSize(999)).toBe('999 B');
    expect(formatReleaseSize(1024)).toBe('1.0 KB');
    expect(formatReleaseSize(356517240)).toBe('340.0 MB');
    expect(formatReleaseSize(5 * 1024 ** 3)).toBe('5.0 GB');
    // Sizes above the last unit stay in TB rather than overflowing.
    expect(formatReleaseSize(2048 * 1024 ** 3)).toBe('2.0 TB');
  });
});
