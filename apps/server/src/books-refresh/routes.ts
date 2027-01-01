import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { STARTED_JOB_DTO } from '@mediarr/shared';

/**
 * Books metadata-refresh trigger (#596). Same shape as the movie
 * metadata-refresh trigger (#36): admin-only mount, answers 202 with the
 * job id that will run. The fixed dedupe id collapses concurrent triggers
 * into one job (BullMQ jobIds). No provider gate, unlike movies:
 * OpenLibrary is anonymous, so the job is never a no-op from missing
 * configuration.
 */
const BOOKS_METADATA_REFRESH_JOB_ID = 'books-metadata-refresh';

export type BooksMetadataRefreshEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createBooksMetadataRefreshTrigger(
  enqueueJob: BooksMetadataRefreshEnqueue,
): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.booksMetadataRefresh, {}, {
      jobId: BOOKS_METADATA_REFRESH_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface BooksMetadataRefreshRouteDeps {
  triggerRefresh: () => Promise<string>;
}

export function booksMetadataRefreshRoutes(deps: BooksMetadataRefreshRouteDeps): Router {
  const router = Router();
  router.post('/metadata/refresh', async (_req, res, next) => {
    try {
      const jobId = await deps.triggerRefresh();
      res.status(202).json(STARTED_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}