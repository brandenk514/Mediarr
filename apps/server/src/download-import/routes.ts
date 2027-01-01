import { Router } from 'express';
import { z } from 'zod';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import {
  DOWNLOAD_IMPORT_DTO,
  DOWNLOAD_IMPORT_LIST_RESPONSE,
  DOWNLOAD_IMPORT_RUNNING,
  DOWNLOAD_IMPORT_SETTINGS_REQUEST,
  STARTED_JOB_DTO,
} from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { DownloadImportRetryResult } from './pipeline.js';
import type { DownloadImportSettingsStore } from './settings.js';
import type { DownloadImportRow, DownloadImportStore } from './store.js';

/**
 * Download-import API (#32): the pipeline's report surface and settings,
 * admin-only global infrastructure like the download clients themselves.
 * Mounted under /api/v1/download-imports in app.ts.
 */

/** Fixed dedupe id: concurrent triggers collapse into one job. */
const DOWNLOAD_IMPORT_JOB_ID = 'download-import';

export type DownloadImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createDownloadImportTrigger(
  enqueueJob: DownloadImportEnqueue,
): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.downloadImport, {}, {
      jobId: DOWNLOAD_IMPORT_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

/**
 * How long a retry may keep its request waiting. Copying a film to another
 * filesystem takes minutes, and proxies give up after 60 seconds or less.
 */
const RETRY_ANSWER_MS = 20_000;

const LIST_QUERY = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const ID_PARAM = z.string().uuid();

function toDto(row: DownloadImportRow) {
  return {
    id: row.id,
    clientId: row.clientId,
    torrentId: row.torrentId,
    name: row.name,
    moduleId: row.moduleId,
    status: row.status,
    reason: row.reason,
    filesImported: row.filesImported,
    filesSkipped: row.filesSkipped,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface DownloadImportRouteDeps {
  store: DownloadImportStore;
  settings: DownloadImportSettingsStore;
  triggerSweep: () => Promise<string>;
  /** Re-runs one failed row's import on demand (#281). */
  retryImport: (row: DownloadImportRow) => Promise<DownloadImportRetryResult>;
  logger: Pick<Logger, 'error'>;
  /** Shorter in tests. */
  retryAnswerMs?: number;
}

/** The outcome, or null when it takes longer than `ms`; the work itself goes on. */
async function withinTime<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work, timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

export function downloadImportRoutes(deps: DownloadImportRouteDeps): Router {
  const router = Router();

  // The report surface: recent import outcomes, newest first.
  router.get('/', async (req, res, next) => {
    try {
      const parsed = LIST_QUERY.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const rows = await deps.store.list(parsed.data.limit);
      res.json(DOWNLOAD_IMPORT_LIST_RESPONSE.parse({ imports: rows.map(toDto) }));
    } catch (error) {
      next(error);
    }
  });

  // Manual sweep trigger: 202 + the job id that will run, the same shape
  // as every other whole-library trigger.
  router.post('/sweep', async (_req, res, next) => {
    try {
      const jobId = await deps.triggerSweep();
      res.status(202).json(STARTED_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });

  // Manual retry (#281): re-runs a failed torrent's import once its cause
  // is fixed — forced, whatever the automatic retry rule says. The updated
  // row answers the request; 409 says the retry cannot run right now, and
  // 202 that it is still placing files: the list tells how that went.
  router.post('/:id/retry', async (req, res, next) => {
    try {
      const parsed = ID_PARAM.safeParse(req.params.id);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const row = await deps.store.get(parsed.data);
      if (row === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      if (row.status !== 'failed') {
        // An imported verdict is final — there is nothing to retry.
        res.status(409).json({ error: 'not_retryable' });
        return;
      }
      const retry = deps.retryImport(row);
      const result = await withinTime(retry, deps.retryAnswerMs ?? RETRY_ANSWER_MS);
      if (result === null) {
        // Nobody waits for it any more, so a failure has to be logged here.
        retry.catch((error: unknown) => {
          deps.logger.error({ importId: row.id, err: error }, 'Import retry failed');
        });
        res.status(202).json(DOWNLOAD_IMPORT_RUNNING.parse({ isRunning: true }));
        return;
      }
      if (result.kind === 'client_error') {
        res.status(502).json({ error: 'download_client_unavailable' });
        return;
      }
      if (result.kind === 'root_folder_not_checked') {
        res.status(503).json({ error: 'root_folder_not_checked' });
        return;
      }
      if (result.kind === 'torrent_gone') {
        res.status(409).json({ error: 'torrent_gone' });
        return;
      }
      if (result.kind === 'not_completed') {
        res.status(409).json({ error: 'not_completed' });
        return;
      }
      if (result.kind === 'busy') {
        // The sweep or another retry holds the import lock.
        res.status(409).json({ error: 'import_running' });
        return;
      }
      if (result.row === null) {
        // The row vanished under the retry (its download client was
        // deleted, cascading the row away) — nothing to answer with.
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.json(DOWNLOAD_IMPORT_DTO.parse(toDto(result.row)));
    } catch (error) {
      next(error);
    }
  });

  router.get('/settings', async (_req, res, next) => {
    try {
      res.json(await deps.settings.getSettings());
    } catch (error) {
      next(error);
    }
  });

  // Partial update: omitted fields keep their stored value; a null file
  // mode clears it (permissions stay untouched).
  router.put('/settings', async (req, res, next) => {
    try {
      const parsed = DOWNLOAD_IMPORT_SETTINGS_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const { mode, fileMode } = parsed.data;
      if (mode !== undefined) {
        await deps.settings.setMode(mode);
      }
      if (fileMode !== undefined) {
        await deps.settings.setFileMode(fileMode);
      }
      res.json(await deps.settings.getSettings());
    } catch (error) {
      next(error);
    }
  });

  return router;
}