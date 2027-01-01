import type { Queue } from 'bullmq';

/**
 * Jobs of earlier versions that nothing runs any more (issue #648): they synced
 * the library with Plex or Jellyfin. Redis keeps a schedule until somebody
 * removes it, and every run of one would fail.
 */
const RETIRED_JOBS = new Set([
  'media-server.health',
  'module.sync',
  'library.scan',
  'tv.import',
  'movie.import',
  'music.import',
  'books.import',
]);

/** Removes their schedules, and the jobs that still wait; before the worker starts. */
export async function removeRetiredJobs(
  queue: Pick<Queue, 'getJobSchedulers' | 'removeJobScheduler' | 'getJobs'>,
): Promise<number> {
  let removed = 0;
  for (const { key } of await queue.getJobSchedulers()) {
    if (RETIRED_JOBS.has(key) && (await queue.removeJobScheduler(key))) removed += 1;
  }
  for (const job of await queue.getJobs(['waiting', 'delayed', 'prioritized'])) {
    if (!RETIRED_JOBS.has(job.name)) continue;
    await job.remove();
    removed += 1;
  }
  return removed;
}
