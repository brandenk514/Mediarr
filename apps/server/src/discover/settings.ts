import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  DEFAULT_DISCOVER_SETTINGS,
  DISCOVER_PREFERENCES,
  DISCOVER_SETTINGS,
  type DiscoverPreferences,
  type DiscoverSettings,
} from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';
import { MOVIE_RELEASE_DATE_COUNTRY_KEY } from '../movie-settings/store.js';

/**
 * What Discover shows (#522), in the generic settings table. The region for
 * release dates is the one that the movies had already (#519).
 */
export const DISCOVER_SETTING_KEYS = {
  releaseRegion: MOVIE_RELEASE_DATE_COUNTRY_KEY,
  streamingRegion: 'discover.streaming-region',
  languages: 'discover.languages',
  hideInLibrary: 'discover.hide-in-library',
  hideRequested: 'discover.hide-requested',
} as const satisfies Record<keyof DiscoverSettings, string>;

/** What a user chose instead, in `user_preferences`. */
export const DISCOVER_PREFERENCES_KEY = 'discover.titles';

const { settings: settingsTable, userPreferences } = schema;

export interface DiscoverSettingsStore {
  get(): Promise<DiscoverSettings>;
  set(settings: DiscoverSettings): Promise<void>;
  preferences(userId: string): Promise<DiscoverPreferences>;
  setPreferences(userId: string, preferences: DiscoverPreferences): Promise<void>;
  /** What counts for this user: their own choice before the admin's. */
  forUser(userId: string | undefined): Promise<DiscoverSettings>;
}

export function createDiscoverSettingsStore(db: MediarrDb): DiscoverSettingsStore {
  // A damaged value, or a code that is no longer known, costs that setting alone.
  const { shape } = DISCOVER_SETTINGS;
  const own = DISCOVER_PREFERENCES.shape;

  async function get(): Promise<DiscoverSettings> {
    const rows = await db
      .select({ key: settingsTable.key, value: settingsTable.value })
      .from(settingsTable)
      .where(inArray(settingsTable.key, Object.values(DISCOVER_SETTING_KEYS)));
    const stored = new Map(rows.map(({ key, value }) => [key, value]));
    const keys = DISCOVER_SETTING_KEYS;
    const defaults = DEFAULT_DISCOVER_SETTINGS;
    return {
      releaseRegion:
        shape.releaseRegion.safeParse(stored.get(keys.releaseRegion)).data ?? defaults.releaseRegion,
      streamingRegion:
        shape.streamingRegion.safeParse(stored.get(keys.streamingRegion)).data ??
        defaults.streamingRegion,
      languages: shape.languages.safeParse(stored.get(keys.languages)).data ?? defaults.languages,
      hideInLibrary:
        shape.hideInLibrary.safeParse(stored.get(keys.hideInLibrary)).data ?? defaults.hideInLibrary,
      hideRequested:
        shape.hideRequested.safeParse(stored.get(keys.hideRequested)).data ?? defaults.hideRequested,
    };
  }

  async function preferences(userId: string): Promise<DiscoverPreferences> {
    const [row] = await db
      .select({ value: userPreferences.value })
      .from(userPreferences)
      .where(
        and(eq(userPreferences.userId, userId), eq(userPreferences.key, DISCOVER_PREFERENCES_KEY)),
      );
    const value = (row?.value ?? {}) as Partial<Record<keyof DiscoverPreferences, unknown>>;
    return {
      releaseRegion: own.releaseRegion.safeParse(value.releaseRegion).data ?? null,
      streamingRegion: own.streamingRegion.safeParse(value.streamingRegion).data ?? null,
      languages: own.languages.safeParse(value.languages).data ?? null,
    };
  }

  return {
    get,
    preferences,

    async set(settings) {
      const updatedAt = new Date();
      // One statement, so all of them or none.
      await db
        .insert(settingsTable)
        .values([
          { key: DISCOVER_SETTING_KEYS.releaseRegion, value: settings.releaseRegion, updatedAt },
          { key: DISCOVER_SETTING_KEYS.streamingRegion, value: settings.streamingRegion, updatedAt },
          { key: DISCOVER_SETTING_KEYS.languages, value: settings.languages, updatedAt },
          { key: DISCOVER_SETTING_KEYS.hideInLibrary, value: settings.hideInLibrary, updatedAt },
          { key: DISCOVER_SETTING_KEYS.hideRequested, value: settings.hideRequested, updatedAt },
        ])
        .onConflictDoUpdate({
          target: settingsTable.key,
          set: { value: sql`excluded.value`, updatedAt },
        });
    },

    async setPreferences(userId, value) {
      await db
        .insert(userPreferences)
        .values({ userId, key: DISCOVER_PREFERENCES_KEY, value })
        .onConflictDoUpdate({
          target: [userPreferences.userId, userPreferences.key],
          set: { value, updatedAt: new Date() },
        });
    },

    async forUser(userId) {
      const [defaults, chosen] = await Promise.all([
        get(),
        userId === undefined ? null : preferences(userId),
      ]);
      return {
        ...defaults,
        releaseRegion: chosen?.releaseRegion ?? defaults.releaseRegion,
        streamingRegion: chosen?.streamingRegion ?? defaults.streamingRegion,
        // An empty list is a choice too: all languages.
        languages: chosen?.languages ?? defaults.languages,
      };
    },
  };
}
