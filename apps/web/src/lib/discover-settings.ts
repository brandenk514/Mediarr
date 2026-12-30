import { useQuery } from '@tanstack/react-query';
import { COUNTRY_CODES, LANGUAGE_CODES } from '@mediarr/shared';
import { api } from './api';
import { languageName } from './track-labels';

/** What Discover shows (#522): the admin's choice, and what users chose for themselves. */

export const DISCOVER_PREFERENCES_KEY = ['discover-preferences'];

export function useDiscoverPreferences() {
  return useQuery({ queryKey: DISCOVER_PREFERENCES_KEY, queryFn: api.discoverPreferences });
}

export interface NamedCode {
  code: string;
  name: string;
}

function named(codes: Iterable<string>, nameOf: (code: string) => string, locale: string) {
  return [...codes]
    .map((code): NamedCode => ({ code, name: nameOf(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}

export function regionName(code: string, locale: string): string {
  return new Intl.DisplayNames(locale, { type: 'region' }).of(code) ?? code;
}

/** Every country, by its name. */
export function regions(locale: string): NamedCode[] {
  return named(COUNTRY_CODES, (code) => regionName(code, locale), locale);
}

/** TMDB has a code of its own for Cantonese. */
export function originalLanguageName(code: string, locale: string): string {
  return languageName(code === 'cn' ? 'yue' : code, locale);
}

/**
 * The languages that a title can be made in, by their names. Chromium has no
 * names for some rare ones: those are left out, unless they are in `chosen`.
 */
export function originalLanguages(locale: string, chosen: string[]): NamedCode[] {
  const names = new Intl.DisplayNames(locale, { type: 'language', fallback: 'none' });
  const codes = [...LANGUAGE_CODES].filter(
    (code) => chosen.includes(code) || names.of(code === 'cn' ? 'yue' : code) !== undefined,
  );
  return named(codes, (code) => originalLanguageName(code, locale), locale);
}

/** "English, French, and Korean". */
export function languageList(codes: string[], locale: string): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(
    codes.map((code) => originalLanguageName(code, locale)),
  );
}
