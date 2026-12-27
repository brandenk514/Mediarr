import { eq } from 'drizzle-orm';
import { RELEASE_DATE_COUNTRY_PATTERN, type MovieSettingsDto } from '@mediarr/shared';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/** The release-date country's key in the generic `settings` table (#519). */
export const MOVIE_RELEASE_DATE_COUNTRY_KEY = 'movies.release-date-country';

/** The country whose TMDB release dates are stored until an admin changes it (#519). */
export const DEFAULT_RELEASE_DATE_COUNTRY = 'US';

/**
 * Pure validation of a stored value — extracted so the corruption checks
 * are testable without a live Postgres (the store methods below are the
 * only other readers), the same shape the download-import settings use.
 */
export function parseStoredReleaseDateCountry(value: string | null): string {
  if (value === null) {
    return DEFAULT_RELEASE_DATE_COUNTRY;
  }
  if (!RELEASE_DATE_COUNTRY_PATTERN.test(value)) {
    throw new StoredDataError(
      `invalid_setting.${MOVIE_RELEASE_DATE_COUNTRY_KEY}`,
      'Stored movie release-date country is invalid',
    );
  }
  return value;
}

export interface MovieSettingsStore {
  /** Effective settings: stored values, or defaults for unset keys. */
  getSettings(): Promise<MovieSettingsDto>;
  setReleaseDateCountry(country: string): Promise<void>;
}

/**
 * The movie-module settings (#519): the country whose TMDB release dates
 * the metadata refresh stores, in the generic `settings` table under the
 * module namespace (#522 reuses the key when it adds the Settings-area
 * controls). Read per refresh run, so a change applies without a restart.
 */
export function createMovieSettingsStore(db: MediarrDb): MovieSettingsStore {
  return {
    async getSettings() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, MOVIE_RELEASE_DATE_COUNTRY_KEY))
        .limit(1);
      // The value is jsonb and only this store writes it, so a non-string
      // means data corruption, not user error (the naming stores' posture).
      let stored: string | null = null;
      if (row !== undefined) {
        if (typeof row.value !== 'string') {
          throw new StoredDataError(
            `invalid_setting.${MOVIE_RELEASE_DATE_COUNTRY_KEY}`,
            `Stored ${MOVIE_RELEASE_DATE_COUNTRY_KEY} setting is not a string`,
          );
        }
        stored = row.value;
      }
      return { releaseDateCountry: parseStoredReleaseDateCountry(stored) };
    },

    async setReleaseDateCountry(country) {
      await db
        .insert(schema.settings)
        .values({ key: MOVIE_RELEASE_DATE_COUNTRY_KEY, value: country })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: country, updatedAt: new Date() },
        });
    },
  };
}