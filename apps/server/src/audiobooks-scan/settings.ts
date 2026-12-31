import { inArray, sql } from 'drizzle-orm';
import {
  AUDIOBOOK_SETTINGS,
  DEFAULT_AUDIOBOOK_SETTINGS,
  type AudiobookSettings,
} from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The audiobook settings (#404), in the generic settings table under
 * 'audiobooks.*' keys, the way the Discover settings are stored (#522).
 * One setting for now: whether `Title - Subtitle` in a folder name is a
 * subtitle — off by default, so a dash inside a title stays part of it.
 */
export const AUDIOBOOK_SETTING_KEYS = {
  subtitleFromFolder: 'audiobooks.subtitle-from-folder',
} as const satisfies Record<keyof AudiobookSettings, string>;

const { settings: settingsTable } = schema;

export interface AudiobookSettingsStore {
  get(): Promise<AudiobookSettings>;
  set(settings: AudiobookSettings): Promise<void>;
}

export function createAudiobookSettingsStore(db: MediarrDb): AudiobookSettingsStore {
  // A damaged value costs that setting alone, never the rest (#404).
  const { shape } = AUDIOBOOK_SETTINGS;

  return {
    async get(): Promise<AudiobookSettings> {
      const rows = await db
        .select({ key: settingsTable.key, value: settingsTable.value })
        .from(settingsTable)
        .where(inArray(settingsTable.key, Object.values(AUDIOBOOK_SETTING_KEYS)));
      const stored = new Map(rows.map(({ key, value }) => [key, value]));
      return {
        subtitleFromFolder:
          shape.subtitleFromFolder.safeParse(stored.get(AUDIOBOOK_SETTING_KEYS.subtitleFromFolder))
            .data ?? DEFAULT_AUDIOBOOK_SETTINGS.subtitleFromFolder,
      };
    },

    async set(settings: AudiobookSettings): Promise<void> {
      const updatedAt = new Date();
      // One statement, so all of them or none — the Discover store's (#522).
      await db
        .insert(settingsTable)
        .values([
          {
            key: AUDIOBOOK_SETTING_KEYS.subtitleFromFolder,
            value: settings.subtitleFromFolder,
            updatedAt,
          },
        ])
        .onConflictDoUpdate({
          target: settingsTable.key,
          set: { value: sql`excluded.value`, updatedAt },
        });
    },
  };
}