import { JOB_NAMES } from '@mediarr/queue';
import type { MetadataRefreshEnqueue } from '../metadata-refresh/worker.js';
import { TV_METADATA_REFRESH_DEDUPE_ID } from '../tv-refresh/routes.js';

/** The modules whose titles come into the library without their details or a cover. */
export type AddedTitlesModule = 'movies' | 'tv' | 'music';

/** When movies that TMDB gave no answer about are asked for again. */
const RETRY_MS = 10 * 60 * 1000;

const options = (id: string) => ({
  // One that is running has its list of titles already, so another one runs
  // after it. A fixed job id, as the other manual triggers have, would drop it.
  deduplication: { id, keepLastIfActive: true },
  removeOnComplete: true,
  removeOnFail: true,
});

/** Asks for the albums that are new; one run takes only so many of them. */
export const refreshAddedAlbums = (enqueue: MetadataRefreshEnqueue): Promise<string> =>
  enqueue(JOB_NAMES.musicMetadataRefresh, { added: true }, options('music-refresh-added'));

/**
 * Asks for the new movies again when TMDB may be back. The job waits in Redis,
 * so a restart does not lose it, and under an id of its own: a scan that finds
 * movies in the meantime does not wait for it.
 */
export const retryAddedMovies = (enqueue: MetadataRefreshEnqueue): Promise<string> =>
  enqueue(
    JOB_NAMES.movieMetadataRefresh,
    { withoutDetails: true },
    { ...options('movies-refresh-added-retry'), delay: RETRY_MS },
  );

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
  return {
    movies: () =>
      enqueueJob(
        JOB_NAMES.movieMetadataRefresh,
        { withoutDetails: true },
        options('movies-refresh-added'),
      ),
    tv: () => enqueueJob(JOB_NAMES.tvMetadataRefresh, {}, options(TV_METADATA_REFRESH_DEDUPE_ID)),
    music: () => refreshAddedAlbums(enqueueMetadataRefreshJob),
  };
}
