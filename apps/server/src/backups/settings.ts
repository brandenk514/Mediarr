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
 * job scheduler, plus the two markers that tell the boot-time catch-up
 * whether a scheduled slot came due while Mediarr was off — when the last
 * scheduled run finished, and when the schedule was last turned on or
 * changed (#570 review: without the second, a schedule that never ran
 * finds no floor and its first backup is lost). All rows live in the
 * generic settings table under the 'backups.' namespace, like the
 * last-result record (#568).
 *
 * Reads are lenient the way the status store's are (#568): a corrupted row
 * reads as the default — schedule off, no marker — instead of failing
 * startup or the settings endpoint. The schedule drives boot, so a stale
 * row must not brick the server. getStoredSchedule is the one strict read:
 * callers that must not act on a default (#570 review: retention) take the
 * null instead.
 */
export const BACKUP_SCHEDULE_KEY = 'backups.schedule';
export const BACKUP_LAST_SCHEDULED_RUN_KEY = 'backups.lastScheduledRun';
/** When the schedule was last turned on or changed (#570 review): the
 * floor the boot catch-up measures a missed slot from, so a schedule that
 * never ran still catches up after a slot came due. Stamped by every
 * setSchedule write. */
export const BACKUP_SCHEDULE_CHANGED_AT_KEY = 'backups.scheduleChangedAt';

export interface BackupScheduleStore {
  /** The effective schedule: the stored row, or the default when unset or
   * unreadable. */
  getSchedule(): Promise<BackupSchedule>;
  /** The stored row exactly as written — null when the row is missing or
   * unreadable. Callers that must not act on the default use this instead
   * of getSchedule (#570 review: retention skips rather than trimming to a
   * keep count nobody chose). */
  getStoredSchedule(): Promise<BackupSchedule | null>;
  setSchedule(schedule: BackupSchedule): Promise<void>;
  /** When the schedule was last turned on or changed, or null when never
   * set or the stored value is unreadable (#570 review). */
  getScheduleChangedAt(): Promise<string | null>;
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

  async function readStoredSchedule(): Promise<BackupSchedule | null> {
    const parsed = BACKUP_SCHEDULE_DTO.safeParse(await readValue(BACKUP_SCHEDULE_KEY));
    // Only this store writes the row, so a shape mismatch means data
    // corruption, not user error — the reader decides what that means:
    // getSchedule falls back to the default, getStoredSchedule says null.
    return parsed.success ? parsed.data : null;
  }

  /** A stored ISO timestamp, or null when the row is missing or garbage —
   * the markers' shared lenient read (#568's posture, #570). */
  async function readMarker(key: string): Promise<string | null> {
    const stored = await readValue(key);
    if (typeof stored !== 'string' || Number.isNaN(new Date(stored).getTime())) {
      return null;
    }
    return stored;
  }

  return {
    async getSchedule(): Promise<BackupSchedule> {
      // A corrupted row reads as "off", the default: the schedule drives
      // boot (#570), so it must never brick the server.
      return (await readStoredSchedule()) ?? { ...DEFAULT_BACKUP_SCHEDULE };
    },

    getStoredSchedule: readStoredSchedule,

    getScheduleChangedAt: () => readMarker(BACKUP_SCHEDULE_CHANGED_AT_KEY),

    async setSchedule(schedule): Promise<void> {
      await upsert(BACKUP_SCHEDULE_KEY, schedule);
      // Every write is a turn-on or a change, so it stamps the moment the
      // boot catch-up measures a missed slot from (#570 review): a schedule
      // that never ran still catches up once a slot came due after this.
      await upsert(BACKUP_SCHEDULE_CHANGED_AT_KEY, new Date().toISOString());
    },

    getLastScheduledRun: () => readMarker(BACKUP_LAST_SCHEDULED_RUN_KEY),

    async setLastScheduledRun(at): Promise<void> {
      await upsert(BACKUP_LAST_SCHEDULED_RUN_KEY, at);
    },
  };
}