import { JOB_NAMES } from '@mediarr/queue';
import type { MetadataRefreshEnqueue } from '../metadata-refresh/worker.js';

/** The modules whose titles come into the library without their details or a cover. */
export type AddedTitlesModule = 'movies' | 'tv' | 'music';

/**
 * Starts the metadata refresh for titles that a library scan has just added,
 * which otherwise have no picture and no description until the daily one.
 * Movies and music ask only for the new titles, so that a single new file does
 * not go through a whole library.
 */
export function createAddedTitlesRefresh({
  enqueueJob,
  enqueueMetadataRefreshJob,
}: {
  /** The shared queue. */
  enqueueJob: MetadataRefreshEnqueue;
  /** The queue of the music and books refreshes. */
  enqueueMetadataRefreshJob: MetadataRefreshEnqueue;
}): Record<AddedTitlesModule, () => Promise<string>> {
  const options = (module: AddedTitlesModule) => ({
    // One that is running has its list of titles already, so another one runs
    // after it. A fixed job id, as the manual triggers have, would drop it.
    deduplication: { id: `${module}-refresh-added`, keepLastIfActive: true },
    removeOnComplete: true,
    removeOnFail: true,
  });
  return {
    movies: () =>
      enqueueJob(JOB_NAMES.movieMetadataRefresh, { withoutDetails: true }, options('movies')),
    tv: () => enqueueJob(JOB_NAMES.tvMetadataRefresh, {}, options('tv')),
    music: () =>
      enqueueMetadataRefreshJob(
        JOB_NAMES.musicMetadataRefresh,
        { added: true },
        options('music'),
      ),
  };
}
