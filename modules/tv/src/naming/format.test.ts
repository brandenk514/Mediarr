import { describe, expect, it } from 'vitest';
import { EPISODE_NAMING_DEFAULT_FORMAT, EPISODE_NAMING_PLACEHOLDERS } from '@mediarr/shared';
import { renderEpisodeFileName, type EpisodeNamingInput } from './format.js';

function input(overrides: Partial<EpisodeNamingInput> = {}): EpisodeNamingInput {
  return {
    seriesTitle: 'Breaking Bad',
    seasonNumber: 1,
    episodeNumber: '2',
    title: 'Pilot',
    ...overrides,
  };
}

describe('renderEpisodeFileName — token semantics (issue #111)', () => {
  it('renders the default format', () => {
    expect(renderEpisodeFileName(EPISODE_NAMING_DEFAULT_FORMAT, input())).toBe(
      'Breaking Bad - S01E02 - Pilot',
    );
  });

  it('zero-pads seasons and episodes to two digits', () => {
    expect(renderEpisodeFileName('{season:00}E{episode:00}', input({ seasonNumber: 5, episodeNumber: '7' }))).toBe('05E07');
    // Three-digit numbers keep their width; padding is a minimum, not a cap.
    expect(renderEpisodeFileName('{season:00}E{episode:00}', input({ seasonNumber: 12, episodeNumber: '103' }))).toBe('12E103');
  });

  it('renders specials as season 00', () => {
    expect(
      renderEpisodeFileName(
        EPISODE_NAMING_DEFAULT_FORMAT,
        input({ seasonNumber: 0, episodeNumber: '5', title: 'Good Cop Bad Cop' }),
      ),
    ).toBe('Breaking Bad - S00E05 - Good Cop Bad Cop');
  });

  it('renders multi-episode ranges scene-style (E-joined, each padded)', () => {
    expect(renderEpisodeFileName('{season:00}E{episode:00}', input({ episodeNumber: '5-6' }))).toBe('01E05E06');
    expect(renderEpisodeFileName('{season:00}E{episode:00}', input({ episodeNumber: '10-11-12' }))).toBe('01E10E11E12');
    expect(renderEpisodeFileName('{season:00}E{episode:00}', input({ episodeNumber: '99-100' }))).toBe('01E99E100');
  });

  it('renders non-numeric episode data verbatim — never guessed', () => {
    expect(renderEpisodeFileName('X{episode:00}X', input({ episodeNumber: 'abc' }))).toBe('XabcX');
    expect(renderEpisodeFileName('X{episode:00}X', input({ episodeNumber: '5-' }))).toBe('X5-X');
    expect(renderEpisodeFileName('X{episode:00}X', input({ episodeNumber: '' }))).toBe('XX');
  });

  it('sanitizes {simple title} for filesystems', () => {
    expect(
      renderEpisodeFileName('{simple title}', input({ title: 'Episode: "Pilot"? <yes>' })),
    ).toBe('Episode Pilot yes');
    expect(renderEpisodeFileName('{simple title}', input({ title: 'a\\b/c:d*e?f"g<h>i|j' }))).toBe('a b c d e f g h i j');
    // Whitespace-only results trim to empty; runs of spaces collapse.
    expect(renderEpisodeFileName('[{simple title}]', input({ title: '  spaced   out  ' }))).toBe('[spaced out]');
  });

  it('renders missing titles as the empty string', () => {
    expect(renderEpisodeFileName('{simple title}', input({ title: null }))).toBe('');
    // The default format keeps its separators — literal, predictable rendering.
    expect(renderEpisodeFileName(EPISODE_NAMING_DEFAULT_FORMAT, input({ title: null }))).toBe(
      'Breaking Bad - S01E02 - ',
    );
  });

  it('substitutes in a single pass — values are never rescanned', () => {
    expect(
      renderEpisodeFileName('{series} - {simple title}', input({ seriesTitle: '{episode:00}', title: '{series}' })),
    ).toBe('{episode:00} - {series}');
  });

  it('leaves unknown and unpaired tokens literal', () => {
    expect(renderEpisodeFileName('S{season:01}E{episode', input())).toBe('S{season:01}E{episode');
  });
});

describe('renderEpisodeFileName — vocabulary coverage', () => {
  it('substitutes every shared placeholder (none passes through)', () => {
    for (const token of EPISODE_NAMING_PLACEHOLDERS) {
      const rendered = renderEpisodeFileName(token, input());
      expect(rendered, `${token} must not pass through verbatim`).not.toBe(token);
      expect(rendered).not.toBe('');
    }
  });
});