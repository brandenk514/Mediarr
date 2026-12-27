import { eq } from 'drizzle-orm';
import {
  BACKUP_SCHEDULE_DTO,
  DEFAULT_BACKUP_SCHEDULE,
  type BackupSchedule,
  type BackupScheduleRequest,
} from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The backup schedule settings (#570): the source of truth for the BullMQ
 * job scheduler, plus the marker that tells the boot-time catch-up whether
 * a scheduled slot came due while Mediarr was off. Both live in the generic
 * settings table under the 'backups.' namespace, like the last-result
 * record (#568).
 *
 * Reads are lenient the way the status store's are (#568): a corrupted row
 * reads as the default — schedule off, no marker — instead of failing
 * startup or the settings endpoint. The schedule drives boot, so a stale
 * row must not brick the server.
 */
export const BACKUP_SCHEDULE_KEY = 'backups.schedule';
export const BACKUP_LAST_SCHEDULED_RUN_KEY = 'backups.lastScheduledRun';

export interface BackupScheduleStore {
  /** The effective schedule: the stored row, or the default when unset or
   * unreadable. */
  getSchedule(): Promise<BackupSchedule>;
  setSchedule(schedule: BackupSchedule): Promise<void>;
  /** When the last scheduled backup job finished, or null when none ever
   * did or the stored value is unreadable. */
  getLastScheduledRun(): Promise<string | null>;
  setLastScheduledRun(at: string): Promise<void>;
}

/**
 * Merge a partial edit over the stored schedule (#570, the download-import
 * settings' posture: omitted fields keep their value). The merge is
 * re-validated, so a stored-but-invalid row can never leak through an
 * edit that touched other fields.
 */
export function mergeScheduleUpdate(
  current: BackupSchedule,
  patch: BackupScheduleRequest,
): BackupSchedule {
  return BACKUP_SCHEDULE_DTO.parse({
    enabled: patch.enabled ?? current.enabled,
    frequency: patch.frequency ?? current.frequency,
    time: patch.time ?? current.time,
    dayOfWeek: patch.dayOfWeek ?? current.dayOfWeek,
    keep: patch.keep ?? current.keep,
  });
}

export function createBackupScheduleStore(db: MediarrDb): BackupScheduleStore {
  async function readValue(key: string): Promise<unknown> {
    const [row] = await db
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(eq(schema.settings.key, key))
      .limit(1);
    return row?.value;
  }

  async function upsert(key: string, value: unknown): Promise<void> {
    await db
      .insert(schema.settings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: { value, updatedAt: new Date() },
      });
  }

  return {
    async getSchedule(): Promise<BackupSchedule> {
      const parsed = BACKUP_SCHEDULE_DTO.safeParse(await readValue(BACKUP_SCHEDULE_KEY));
      // Only this store writes the row, so a shape mismatch means data
      // corruption, not user error — it reads as "off", the default.
      return parsed.success ? parsed.data : { ...DEFAULT_BACKUP_SCHEDULE };
    },

    async setSchedule(schedule): Promise<void> {
      await upsert(BACKUP_SCHEDULE_KEY, schedule);
    },

    async getLastScheduledRun(): Promise<string | null> {
      const stored = await readValue(BACKUP_LAST_SCHEDULED_RUN_KEY);
      if (typeof stored !== 'string' || Number.isNaN(new Date(stored).getTime())) {
        return null;
      }
      return stored;
    },

    async setLastScheduledRun(at): Promise<void> {
      await upsert(BACKUP_LAST_SCHEDULED_RUN_KEY, at);
    },
  };
}