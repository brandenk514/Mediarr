import { eq } from 'drizzle-orm';
import {
  DEFAULT_LIBRARY_SCAN_SETTINGS,
  LIBRARY_SCAN_SETTINGS_DTO,
  type LibraryScanSettings,
  type LibraryScanSettingsRequest,
} from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The library scan settings (issue #647): the schedule and the watching
 * switch, one row for every media type, in the generic settings table like
 * the backup schedule's (#570). The row is the source of truth; the Redis
 * scheduler and the folder watcher are re-applied from it at boot and after
 * every settings write.
 *
 * Reads are lenient the way the backup schedule's are (#570): a corrupted
 * row reads as the defaults — scheduled daily at 04:00, watching on —
 * instead of failing startup or the settings endpoint. The schedule and the
 * watcher drive the server's behaviour, so a stale row must not brick it.
 */
export const LIBRARY_SCAN_SETTINGS_KEY = 'library-scan.settings';

export interface LibraryScanSettingsStore {
  /** The effective settings: the stored row, or the defaults when unset or
   * unreadable. */
  getSettings(): Promise<LibraryScanSettings>;
  setSettings(settings: LibraryScanSettings): Promise<void>;
}

/**
 * Merge a partial edit over the stored settings (issue #647, the backup
 * schedule's #570 posture: omitted fields keep their value). The merge is
 * re-validated, so a stored-but-invalid row can never leak through an edit
 * that touched other fields.
 */
export function mergeSettingsUpdate(
  current: LibraryScanSettings,
  patch: LibraryScanSettingsRequest,
): LibraryScanSettings {
  return LIBRARY_SCAN_SETTINGS_DTO.parse({
    schedule: {
      enabled: patch.schedule?.enabled ?? current.schedule.enabled,
      frequency: patch.schedule?.frequency ?? current.schedule.frequency,
      time: patch.schedule?.time ?? current.schedule.time,
      dayOfWeek: patch.schedule?.dayOfWeek ?? current.schedule.dayOfWeek,
    },
    watch: {
      enabled: patch.watch?.enabled ?? current.watch.enabled,
    },
  });
}

export function createLibraryScanSettingsStore(db: MediarrDb): LibraryScanSettingsStore {
  return {
    async getSettings(): Promise<LibraryScanSettings> {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, LIBRARY_SCAN_SETTINGS_KEY))
        .limit(1);
      const parsed = LIBRARY_SCAN_SETTINGS_DTO.safeParse(row?.value);
      // Only this store writes the row, so a shape mismatch means data
      // corruption, not user error — it reads as the defaults, the way the
      // backup schedule's corrupted row reads as "off" (#570). The copy is
      // deep: the settings have nested parts a caller could mutate.
      return parsed.success
        ? parsed.data
        : structuredClone(DEFAULT_LIBRARY_SCAN_SETTINGS);
    },

    async setSettings(settings): Promise<void> {
      await db
        .insert(schema.settings)
        .values({ key: LIBRARY_SCAN_SETTINGS_KEY, value: settings })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: settings, updatedAt: new Date() },
        });
    },
  };
}