import { eq } from 'drizzle-orm';
import { BACKUP_LAST_RESULT_DTO, type BackupLastResultDto } from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The last backup attempt's outcome (#568): the create request answers 202
 * before the dump runs, so a full disk, a failed dump or a version mismatch
 * must stay visible after the job is gone — #570 and #571 read it from the
 * settings API. Stored in the generic settings table under the 'backups.'
 * namespace, like every other server-side setting.
 */
export const BACKUP_LAST_RESULT_KEY = 'backups.lastResult';

export interface BackupStatusStore {
  /** The last finished attempt; null when none ran or the stored value is unreadable. */
  get(): Promise<BackupLastResultDto | null>;
  set(result: BackupLastResultDto): Promise<void>;
}

export function createBackupStatusStore(db: MediarrDb): BackupStatusStore {
  return {
    async get(): Promise<BackupLastResultDto | null> {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, BACKUP_LAST_RESULT_KEY))
        .limit(1);
      if (row === undefined) {
        return null;
      }
      // Only this store writes the value, so a shape mismatch means data
      // corruption, not user error — and a status endpoint must not die over
      // a stale row: it reads as "no result yet".
      const parsed = BACKUP_LAST_RESULT_DTO.safeParse(row.value);
      return parsed.success ? parsed.data : null;
    },
    async set(result: BackupLastResultDto): Promise<void> {
      await db
        .insert(schema.settings)
        .values({ key: BACKUP_LAST_RESULT_KEY, value: result })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: result, updatedAt: new Date() },
        });
    },
  };
}