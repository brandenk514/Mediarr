import { describe, expect, it } from 'vitest';
import {
  EPISODE_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  parseEpisodeNamingFormat,
} from './api.js';

describe('parseEpisodeNamingFormat (issue #111)', () => {
  it('accepts the default format and trims surrounding whitespace', () => {
    expect(parseEpisodeNamingFormat(EPISODE_NAMING_DEFAULT_FORMAT)).toEqual({
      ok: true,
      format: EPISODE_NAMING_DEFAULT_FORMAT,
    });
    expect(parseEpisodeNamingFormat('  {episode:00}  ')).toEqual({
      ok: true,
      format: '{episode:00}',
    });
  });

  it('accepts literal text and unpaired braces', () => {
    expect(parseEpisodeNamingFormat('Show S01E{episode:00} [GRP]')).toEqual({
      ok: true,
      format: 'Show S01E{episode:00} [GRP]',
    });
    // Unpaired braces are literal text; a `{` … `}` span is one token.
    expect(parseEpisodeNamingFormat('left { bracket')).toEqual({
      ok: true,
      format: 'left { bracket',
    });
    expect(parseEpisodeNamingFormat('lone } brace')).toEqual({
      ok: true,
      format: 'lone } brace',
    });
  });

  it('rejects empty and non-string input', () => {
    expect(parseEpisodeNamingFormat('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat(undefined)).toEqual({ ok: false, reason: 'empty' });
    expect(parseEpisodeNamingFormat(42)).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects formats over the length cap', () => {
    const tooLong = '{series}'.padEnd(EPISODE_NAMING_FORMAT_MAX_LENGTH + 1, 'x');
    expect(parseEpisodeNamingFormat(tooLong)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('rejects unknown placeholders and lists them, deduped', () => {
    expect(
      parseEpisodeNamingFormat('{series} - S{season:00}E{episode:00} - {seasn} {seasn}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{seasn}'],
    });
    expect(
      parseEpisodeNamingFormat('{Series} {episode} {simple title}'),
    ).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{Series}', '{episode}'],
    });
  });

  it('treats nested-brace fragments as unknown tokens', () => {
    expect(parseEpisodeNamingFormat('{a{series}}')).toEqual({
      ok: false,
      reason: 'unknown_placeholder',
      unknown: ['{a{series}'],
    });
  });
});