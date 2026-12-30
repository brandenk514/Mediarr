import { describe, expect, it } from 'vitest';
import css from './index.css?raw';
import { READER_THEMES } from './lib/reader/themes';

const colors = new Map(
  [...css.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]),
);

/** Of a color such as #ffffff, or of the token with that name. */
function luminance(token: string): number {
  const hex = token.startsWith('#') ? token : colors.get(token);
  if (!hex) throw new Error(`No color token named ${token}`);
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light! + 0.05) / (dark! + 0.05);
}

const backgrounds = ['canvas', 'surface', 'raised', 'field', 'control'];
const texts = ['ink', 'ink-soft', 'ink-muted', 'accent', 'accent-ink', 'good', 'problem'];

describe('theme colors meet WCAG AA', () => {
  it.each(backgrounds.flatMap((bg) => texts.map((text) => [text, bg] as const)))(
    '%s text on %s',
    (text, bg) => {
      expect(contrast(text, bg)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each([
    ['on-accent', 'accent'],
    ['on-play', 'play'],
    ['accent-ink', 'accent-surface'],
    ['ink', 'accent-surface'],
    ['problem', 'problem-surface'],
    ['ink', 'problem-surface'],
  ])('%s text on %s', (text, bg) => {
    expect(contrast(text, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(backgrounds)('control edges on %s', (bg) => {
    expect(contrast('line-control', bg)).toBeGreaterThanOrEqual(3);
  });

  it.each(Object.entries(READER_THEMES))('the %s theme of the reader', (_, theme) => {
    expect(contrast(theme.text, theme.background)).toBeGreaterThanOrEqual(7);
    expect(contrast(theme.dim, theme.background)).toBeGreaterThanOrEqual(4.5);
  });
});
