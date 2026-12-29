import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import {
  BACKUP_SCHEDULE_REQUEST,
  BACKUP_STATUS_DTO,
  type BackupInfoDto,
  type BackupListItemDto,
  type BackupSchedule,
} from '@mediarr/shared';
import { mergeScheduleUpdate, type BackupScheduleStore } from './settings.js';
import { BACKUP_NAME_PATTERN, BackupError, type BackupService } from './service.js';
import type { BackupStatusStore } from './status.js';
import { matchVersion } from './version-match.js';

/**
 * The fixed job id keeps backups running one at a time (#568): a trigger
 * while the create job still exists returns that job instead of queueing a
 * second dump, and the id frees itself when the job is removed. The boot
 * catch-up (#570) enqueues under the same id, so a missed slot that
 * overlaps a pending manual backup collapses into that one.
 */
export const BACKUP_CREATE_JOB_ID = 'mediarr-backup-create';

export interface BackupRoutesDeps {
  service: BackupService;
  /** The stored outcome of the last backup attempt (#568); /status returns it. */
  backupStatus: BackupStatusStore;
  /** The schedule settings and the last scheduled run marker (#570). */
  scheduleStore: BackupScheduleStore;
  /** Re-applies the Redis job scheduler after a settings change (#570). */
  syncSchedule(schedule: BackupSchedule): Promise<void>;
  /** Whether the job with `BACKUP_CREATE_JOB_ID` is waiting or running (#571). */
  isQueued(): Promise<boolean>;
  enqueueJob(
    jobName: JobName,
    data: unknown,
    opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
  ): Promise<string>;
}

// Request names are validated against the server-generated shape before the
// service ever touches a path: a request name cannot leave the backup
// directory even in principle (#568 acceptance).
const BACKUP_NAME_SCHEMA = z.string().regex(BACKUP_NAME_PATTERN);

/**
 * The one fact a backup cannot carry and the settings section must say out
 * loud (#568): the dump holds password hashes and credentials encrypted with
 * CREDENTIAL_KEY, but never the key itself — without it a restored backup's
 * credentials are unusable, so the key belongs somewhere else (#571 shows it).
 */
const BACKUP_INFO: BackupInfoDto = {
  credentialKeyIncluded: false,
  note: 'A backup contains the whole database: password hashes and credentials encrypted with CREDENTIAL_KEY. The key itself is never part of a backup — without it, a restored backup has no usable credentials, so keep the key somewhere else.',
};

export function backupRoutes(deps: BackupRoutesDeps): Router {
  const router = Router();

  router.post('/', async (_req, res, next) => {
    try {
      // Answer now: the job's outcome is recorded as the last backup result
      // (#568), so a failure stays visible on /status after this 202.
      await deps.service.assertStorageWritable();
      const jobId = await deps.enqueueJob(JOB_NAMES.backupCreate, {}, {
        jobId: BACKUP_CREATE_JOB_ID,
        removeOnComplete: true,
        removeOnFail: true,
      });
      res.status(202).json({ jobId });
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.get('/', async (_req, res, next) => {
    try {
      const [backups, current] = await Promise.all([
        deps.service.list(),
        deps.service.currentVersions(),
      ]);
      const items: BackupListItemDto[] = backups.map((backup) => ({
        ...backup,
        versionMatch: matchVersion(backup, current),
      }));
      res.json(items);
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Static, and registered before the parameterized routes: what a backup
  // contains and what it cannot (#568), so the UI warns in the API's words.
  router.get('/info', (_req, res) => {
    res.json(BACKUP_INFO);
  });

  // Backup health (#568, #571): the create request answers 202 before the
  // dump runs, so the outcome, the running state and the storage warnings
  // (a directory baked into the image loses its backups at the next
  // upgrade) all have to be readable after the fact.
  router.get('/status', async (_req, res, next) => {
    try {
      const [queued, warnings, lastResult] = await Promise.all([
        deps.isQueued(),
        deps.service.storageWarnings(),
        deps.backupStatus.get(),
      ]);
      res.json(
        BACKUP_STATUS_DTO.parse({
          running: deps.service.isRunning(),
          queued,
          lastResult,
          warnings,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // The schedule settings (#570): off by default. GET answers the
  // effective schedule — the stored row, or the defaults.
  router.get('/settings', async (_req, res, next) => {
    try {
      res.json(await deps.scheduleStore.getSchedule());
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Partial update (#570, the download-import settings' posture): omitted
  // fields keep their stored value. The row is stored BEFORE the scheduler
  // is re-applied — the settings are the source of truth, so a Redis
  // failure behind a 500 leaves the new schedule to be reconciled at the
  // next boot instead of lost.
  router.put('/settings', async (req, res, next) => {
    try {
      const parsed = BACKUP_SCHEDULE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const schedule = mergeScheduleUpdate(await deps.scheduleStore.getSchedule(), parsed.data);
      await deps.scheduleStore.setSchedule(schedule);
      await deps.syncSchedule(schedule);
      res.json(schedule);
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.get('/:name/download', async (req, res, next) => {
    try {
      if (!BACKUP_NAME_SCHEMA.safeParse(req.params.name).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const { stream, record } = await deps.service.openDownload(req.params.name);
      // The service owns every path and the stream; the handler only sets
      // headers and pipes. res.attachment is injection-free here: the name
      // passed the server-generated pattern, so it holds no quotes or breaks.
      res.type('application/octet-stream');
      res.attachment(record.name);
      res.setHeader('Content-Length', String(record.sizeBytes));
      // Otherwise nginx first stores up to 1 GB of it on its own disk (#571).
      res.setHeader('X-Accel-Buffering', 'no');
      stream.on('error', (error) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        next(error);
      });
      // A client that walks away mid-download must not leave the dump open.
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:name', async (req, res, next) => {
    try {
      if (!BACKUP_NAME_SCHEMA.safeParse(req.params.name).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await deps.service.remove(req.params.name);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof BackupError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}