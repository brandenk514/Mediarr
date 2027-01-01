import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { STARTED_JOB_DTO } from '@mediarr/shared';

/**
 * Music metadata-refresh trigger (#596). Same shape as the movie
 * metadata-refresh trigger (#36): admin-only mount, answers 202 with the
 * job id that will run. The fixed dedupe id collapses concurrent triggers
 * into one job (BullMQ jobIds). No provider gate, unlike movies:
 * MusicBrainz is anonymous, so the job is never a no-op from missing
 * configuration.
 */
const MUSIC_METADATA_REFRESH_JOB_ID = 'music-metadata-refresh';

export type MusicMetadataRefreshEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createMusicMetadataRefreshTrigger(
  enqueueJob: MusicMetadataRefreshEnqueue,
): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.musicMetadataRefresh, {}, {
      jobId: MUSIC_METADATA_REFRESH_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface MusicMetadataRefreshRouteDeps {
  triggerRefresh: () => Promise<string>;
}

export function musicMetadataRefreshRoutes(deps: MusicMetadataRefreshRouteDeps): Router {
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