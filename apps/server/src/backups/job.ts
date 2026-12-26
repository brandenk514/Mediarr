import type { BackupLastResultDto } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import { BackupError, type BackupService } from './service.js';
import type { BackupStatusStore } from './status.js';

/**
 * The worker's backup handler (#568): the create request answers 202 before
 * the dump runs, so the outcome has to outlive the job — every attempt is
 * recorded as the last result in settings, where the status API returns it
 * for the admin (#570 and #571 read it from there).
 *
 * A static BackupError code is the job's whole story; anything unexpected
 * keeps failing the job but is recorded under the generic code, so no error
 * message can leak into settings. A settings write that fails must not turn
 * a finished backup into a failed job — it only warns.
 */
export interface BackupJobDeps {
  service: Pick<BackupService, 'create'>;
  status: BackupStatusStore;
  logger: Pick<Logger, 'warn'>;
  now?: () => Date;
}

export function createBackupJob(deps: BackupJobDeps): () => Promise<void> {
  const now = deps.now ?? (() => new Date());
  const record = async (ok: boolean, code: string | null): Promise<void> => {
    const result: BackupLastResultDto = { at: now().toISOString(), ok, code };
    try {
      await deps.status.set(result);
    } catch {
      deps.logger.warn(
        { code: 'backup_result_unrecorded' },
        'Could not store the backup result',
      );
    }
  };
  return async () => {
    try {
      await deps.service.create();
      await record(true, null);
    } catch (error) {
      const code = error instanceof BackupError ? error.code : 'backup_failed';
      deps.logger.warn({ code }, 'Backup job failed');
      await record(false, code);
      if (!(error instanceof BackupError)) {
        throw error;
      }
    }
  };
}