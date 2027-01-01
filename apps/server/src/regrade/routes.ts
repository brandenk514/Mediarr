import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { STARTED_JOB_DTO } from '@mediarr/shared';

export type RegradeEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

/** Each module's re-grade job, and the id that keeps it to one at a time. */
const REGRADE_JOBS = {
  tv: { name: JOB_NAMES.tvRegrade, jobId: 'tv-regrade' },
  movies: { name: JOB_NAMES.movieRegrade, jobId: 'movie-regrade' },
  music: { name: JOB_NAMES.musicRegrade, jobId: 'music-regrade' },
  books: { name: JOB_NAMES.booksRegrade, jobId: 'books-regrade' },
} as const;

/**
 * Queues a module's re-grade (#110, #37, #41, #45). The fixed job id
 * collapses concurrent triggers into one job (BullMQ jobIds); completed jobs
 * are removed, freeing the id again. Profile edits also enqueue it
 * best-effort (quality-profiles service), so the manual trigger is the
 * recovery path when that enqueue failed.
 */
export function createRegradeTrigger(
  module: keyof typeof REGRADE_JOBS,
  enqueueJob: RegradeEnqueue,
): () => Promise<string> {
  // eslint-disable-next-line security/detect-object-injection -- a typed module id, never input
  const { name, jobId } = REGRADE_JOBS[module];
  return () => enqueueJob(name, {}, { jobId, removeOnComplete: true, removeOnFail: true });
}

/** The manual trigger: admin-only mount, answers 202 with the job id that will run. */
export function regradeRoutes(deps: { triggerRegrade: () => Promise<string> }): Router {
  const router = Router();
  router.post('/regrade', async (_req, res, next) => {
    try {
      const jobId = await deps.triggerRegrade();
      res.status(202).json(STARTED_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
