import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { ERROR_RESPONSE, STARTED_JOB_DTO } from '@mediarr/shared';

/**
 * TV metadata-refresh trigger (issue #103). Same shape as the TV import
 * trigger: admin-only mount, answers 202 with the job id that will run. The
 * fixed dedupe id collapses concurrent triggers into one job. The refresh after
 * a library scan has the same id: both go through every series, so two of them
 * must not run side by side on the shared worker.
 */
export const TV_METADATA_REFRESH_DEDUPE_ID = 'tv-metadata-refresh';

export type TvMetadataRefreshEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: {
    deduplication?: { id: string };
    removeOnComplete?: boolean;
    removeOnFail?: boolean;
  },
) => Promise<string>;

export function createTvMetadataRefreshTrigger(
  enqueueJob: TvMetadataRefreshEnqueue,
): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.tvMetadataRefresh, {}, {
      deduplication: { id: TV_METADATA_REFRESH_DEDUPE_ID },
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface TvMetadataRefreshRouteDeps {
  triggerRefresh: () => Promise<string>;
  /** False without a TMDB API key — the job would be a no-op, so say so now. */
  providerConfigured: boolean;
}

export function tvMetadataRefreshRoutes(deps: TvMetadataRefreshRouteDeps): Router {
  const router = Router();
  router.post('/metadata/refresh', async (_req, res, next) => {
    if (!deps.providerConfigured) {
      res.status(503).json(ERROR_RESPONSE.parse({ error: 'provider_not_configured' }));
      return;
    }
    try {
      const jobId = await deps.triggerRefresh();
      res.status(202).json(STARTED_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}