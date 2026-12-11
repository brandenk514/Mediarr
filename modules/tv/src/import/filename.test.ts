import { describe, expect, it } from 'vitest';
import { parseEpisodePath } from './filename.js';

describe('parseEpisodePath — parsed patterns', () => {
  const cases: Array<[string, number, number[]]> = [
    // Standard SxxExx with release-style separators.
    ['Show.S01E02.1080p.BluRay.mkv', 1, [2]],
    ['/tv/Shows/show - s01e02 - pilot.mp4', 1, [2]],
    // Single-digit season/episode and spaced forms.
    ['Show S1 E2.mkv', 1, [2]],
    ['show s01 e02.avi', 1, [2]],
    // 1x02 shorthand.
    ['Show_1x02_epic.mkv', 1, [2]],
    ['Daredevil.S01E01.720p.x264.mkv', 1, [1]],
    // Multi-episode: joined, dashed, spaced.
    ['Show.S01E02E03.mkv', 1, [2, 3]],
    ['Show - S01E02-E03.mp4', 1, [2, 3]],
    ['Show S01E02 03.mkv', 1, [2, 3]],
    ['Show.S02E10E11E12.1080p.mkv', 2, [10, 11, 12]],
    // Specials land in season 0.
    ['show.s00e05.special.mkv', 0, [5]],
    // Windows paths.
    ['C:\\tv\\Show\\Season 1\\Show S01E04.mkv', 1, [4]],
    // Three-digit numbers.
    ['Show.S01E103.mkv', 1, [103]],
    // Leading punctuation/brackets around the token.
    ['[Group] Show (S03E07) [1080p].mkv', 3, [7]],
  ];
  it.each(cases)('parses %s', (path, seasonNumber, episodes) => {
    expect(parseEpisodePath(path)).toEqual({ kind: 'parsed', seasonNumber, episodes });
  });
});

describe('parseEpisodePath — unparsed reporting', () => {
  it('reports no_season for episode words without a season token', () => {
    expect(parseEpisodePath('Show - Episode 5.mkv')).toEqual({
      kind: 'unparsed',
      reason: 'no_season',
    });
    expect(parseEpisodePath('Show ep 12.avi')).toEqual({
      kind: 'unparsed',
      reason: 'no_season',
    });
  });

  it('reports ambiguous when conflicting numbering tokens appear', () => {
    expect(parseEpisodePath('Show S01E01 S02E05.mkv')).toEqual({
      kind: 'unparsed',
      reason: 'ambiguous',
    });
    expect(parseEpisodePath('Show 1x01 S02E05.mkv')).toEqual({
      kind: 'unparsed',
      reason: 'ambiguous',
    });
  });

  it('reports no_numbering when only quality/release tokens are present', () => {
    for (const path of [
      'Show.720p.WEB-DL.x264.mkv',
      'Some.Show.2011.1080p.BluRay.DDPA5.1.mkv',
      'Show.1080x1920.mkv',
      'random files.mkv',
      'Show (2017).mkv',
    ]) {
      expect(parseEpisodePath(path)).toEqual({ kind: 'unparsed', reason: 'no_numbering' });
    }
  });

  it('never mistakes resolution or codec tokens for numbering', () => {
    // "1080p" after the token must not become a second episode number.
    expect(parseEpisodePath('Show.S01E02.1080p.mkv')).toEqual({
      kind: 'parsed',
      seasonNumber: 1,
      episodes: [2],
    });
    expect(parseEpisodePath('Show.S01E02.x264-GROUP.mkv')).toEqual({
      kind: 'parsed',
      seasonNumber: 1,
      episodes: [2],
    });
  });

  it('handles empty and dotless names gracefully', () => {
    expect(parseEpisodePath('')).toEqual({ kind: 'unparsed', reason: 'no_numbering' });
    expect(parseEpisodePath('/tv/Show/S01E02')).toEqual({
      kind: 'parsed',
      seasonNumber: 1,
      episodes: [2],
    });
  });
});