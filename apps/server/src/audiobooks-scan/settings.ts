import { inArray, sql } from 'drizzle-orm';
import {
  AUDIOBOOK_SETTINGS,
  DEFAULT_AUDIOBOOK_SETTINGS,
  type AudiobookSettings,
} from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The audiobook settings (#404, #405, #407), in the generic settings table
 * under 'audiobooks.*' keys, the way the Discover settings are stored
 * (#522): whether `Title - Subtitle` in a folder name is a subtitle — off
 * by default, so a dash inside a title stays part of it — the order the
 * metadata sources fold in, the last one winning (#405), and the store
 * region the metadata provider looks ASINs up in (#407), and from which
 * percentage on a book counts as played (#417).
 */
export const AUDIOBOOK_SETTING_KEYS = {
  subtitleFromFolder: 'audiobooks.subtitle-from-folder',
  metadataPrecedence: 'audiobooks.metadata-precedence',
  metadataRegion: 'audiobooks.metadata-region',
  playedFromPercent: 'audiobooks.played-from-percent',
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
        // A damaged or partial precedence falls back to the default, the
        // rule every setting here follows (#404, #405).
        metadataPrecedence:
          shape.metadataPrecedence.safeParse(stored.get(AUDIOBOOK_SETTING_KEYS.metadataPrecedence))
            .data ?? DEFAULT_AUDIOBOOK_SETTINGS.metadataPrecedence,
        // A damaged or unknown region falls back to the default the same
        // way (#407): a lookup asks the catalog the setting means, never
        // one the stored value broke.
        metadataRegion:
          shape.metadataRegion.safeParse(stored.get(AUDIOBOOK_SETTING_KEYS.metadataRegion))
            .data ?? DEFAULT_AUDIOBOOK_SETTINGS.metadataRegion,
        playedFromPercent:
          shape.playedFromPercent.safeParse(stored.get(AUDIOBOOK_SETTING_KEYS.playedFromPercent))
            .data ?? DEFAULT_AUDIOBOOK_SETTINGS.playedFromPercent,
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
          {
            key: AUDIOBOOK_SETTING_KEYS.metadataPrecedence,
            value: settings.metadataPrecedence,
            updatedAt,
          },
          {
            key: AUDIOBOOK_SETTING_KEYS.metadataRegion,
            value: settings.metadataRegion,
            updatedAt,
          },
          {
            key: AUDIOBOOK_SETTING_KEYS.playedFromPercent,
            // Null is no value for the column: as JSON it is one.
            value: sql`${JSON.stringify(settings.playedFromPercent)}::jsonb`,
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