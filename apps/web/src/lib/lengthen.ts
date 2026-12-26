import type { Catalog } from './i18n';

const FILLER = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

function lengthenText(text: string): string {
  // Short texts grow the most in translation.
  const target = text.length * (text.length <= 20 ? 2 : 1.4);
  let result = text;
  for (let i = 0; result.length < target; i += 1) result += ` ${FILLER[i % FILLER.length]}`;
  return `[${result}]`;
}

/**
 * A stand-in for a language with longer words than English, to find layouts
 * that break. A missing bracket means the text is cut off; text without
 * brackets is not in the translation files yet.
 */
export function lengthen(catalog: Catalog): Catalog {
  return Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [
      key,
      typeof value === 'string' ? lengthenText(value) : lengthen(value),
    ]),
  );
}
