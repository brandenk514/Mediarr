import type { ReadingPreferences } from '@mediarr/shared';

/** The colors of the reader (docs/design/reader.webp). theme.test.ts checks their contrast. */
export const READER_THEMES: Record<
  ReadingPreferences['theme'],
  { background: string; text: string; dim: string; track: string; scheme: 'dark' | 'light' }
> = {
  dark: { background: '#15151b', text: '#e3e3ea', dim: '#b4b4c2', track: '#3a3a46', scheme: 'dark' },
  sepia: { background: '#f3e8d2', text: '#3b2f20', dim: '#6a573c', track: '#d3c3a3', scheme: 'light' },
  light: { background: '#ffffff', text: '#1b1b22', dim: '#5a5a68', track: '#d5d5dd', scheme: 'light' },
};

export const READER_FONTS: Record<ReadingPreferences['font'], string> = {
  serif: "Georgia, 'Times New Roman', serif",
  sans: "'Helvetica Neue', Arial, sans-serif",
};
