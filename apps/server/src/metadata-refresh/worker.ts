import {
  createBooksRefreshStore,
  runBooksMetadataRefresh,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import {
  createMusicRefreshStore,
  runMusicMetadataRefresh,
  type MusicMetadataProvider,
} from '@mediarr/module-music';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  JOB_NAMES,
  METADATA_REFRESH_QUEUE_NAME,
  type connectionOptionsFromUrl,
  type JobName,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';

/**
 * The music and books metadata refreshes (#596 review) get a queue and
 * worker of their own, apart from the shared ones — the way the scans
 * (#637) and the identification (#640) are. On the shared worker's two
 * slots a 5,000-album sweep ran for hours every day and held up every
 * download import, sync and health check behind it.
 *
 * The daily schedulers carry the review's scope: a scheduled run asks only
 * for the titles worth a daily look — the ones with no date, or with one in
 * the future or recent — while the manual trigger asks for everything. The
 * shutdown signal stops a running sweep between two titles instead of letting
 * it hold the process through the whole run (#596 review).
 */

/** How often the background sweeps refresh music and books metadata (#596). */
const MUSIC_METADATA_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const BOOKS_METADATA_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * The "recent" window the daily scope asks from (#596 review): a title
 * whose date falls within this many days of today — or after it, or that
 * carries none — is worth a daily look; an older date is settled and waits
 * for the full sweep. The review's "titles without a date, or with one that
 * is in the future or recent … the rest can wait weeks".
 */
const DAILY_RECENT_WINDOW_DAYS = 14;

/**
 * The YYYY-MM-DD cutoff the daily scope asks from: `now` minus the recent
 * window. Dates on or after it (recent or future) and dateless titles are
 * in scope; older dates wait. Exported for the test that pins the window.
 */
export function dailyCutoffDay(now: Date): string {
  const cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - DAILY_RECENT_WINDOW_DAYS);
  return cutoff.toISOString().slice(0, 10);
}

/**
 * The cutoff a job runs under (#596 review): the daily scheduled run carries
 * `{ daily: true }` and scopes to recent or future dates; the manual trigger
 * carries no flag and asks for everything. Absent flag: the full sweep.
 */
export function refreshCutoffDay(job: { data?: unknown }): string | undefined {
  const data = job.data as { daily?: boolean } | null | undefined;
  return data?.daily === true ? dailyCutoffDay(new Date()) : undefined;
}

/** Enqueues a music/books metadata-refresh job and returns the job id. */
export type MetadataRefreshEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export interface MetadataRefresh {
  /** For the system stats, which count the jobs of every queue. */
  queue: ReturnType<typeof createQueue>;
  /** Enqueues a manual refresh on the dedicated queue; returns the job id. */
  enqueue: MetadataRefreshEnqueue;
  /** Stops a running sweep between two titles instead of waiting it out. */
  close(): Promise<void>;
}

/**
 * The queue and worker for the music and books metadata refreshes (#596
 * review), apart from the shared ones. Both refreshes ride it — one at a
 * time, the way the scans and the identification run — so neither holds up
 * the jobs the shared worker exists for.
 */
export async function startMetadataRefresh({
  db,
  redis,
  connection,
  musicMetadataProvider,
  booksMetadataProvider,
  logger,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  musicMetadataProvider: MusicMetadataProvider;
  booksMetadataProvider: BooksMetadataProvider;
  logger: Logger;
}): Promise<MetadataRefresh> {
  const queue = createQueue(connection, METADATA_REFRESH_QUEUE_NAME);
  const shutdown = new AbortController();
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.musicMetadataRefresh]: async (job) => {
        const summary = await runMusicMetadataRefresh(
          createMusicRefreshStore(db),
          musicMetadataProvider,
          // The shutdown signal stops the sweep between two albums (#596
          // review); the daily scope asks only for recent or future dates.
          { signal: shutdown.signal, cutoffDay: refreshCutoffDay(job) },
        );
        logger.info(summary, 'Music metadata refresh completed');
      },
      [JOB_NAMES.booksMetadataRefresh]: async (job) => {
        const summary = await runBooksMetadataRefresh(
          createBooksRefreshStore(db),
          booksMetadataProvider,
          // The same signal and scope as the music sweep (#596 review).
          { signal: shutdown.signal, cutoffDay: refreshCutoffDay(job) },
        );
        logger.info(summary, 'Books metadata refresh completed');
      },
    },
    // One at a time: each sweep is provider-paced and can run for hours, and
    // a second one beside it would only split the same attention.
    1,
    METADATA_REFRESH_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  // The system stats list these jobs with those of the shared worker (#514).
  attachJobOutcomeRecording(worker, { redis, logger });

  const enqueue: MetadataRefreshEnqueue = async (jobName, data, opts) =>
    String((await queue.add(jobName, data, opts)).id);

  // Daily schedulers on the dedicated queue (#596 review): the scoped run
  // asks only for recent or future dates, so a large library does not hold
  // the queue for hours. As new schedulers they run their first job right
  // away on boot — the post-upgrade refresh that fills existing libraries'
  // dates (every title is dateless after the migration, so the scoped run
  // fills them all) — and the cadence keeps them filled after that.
  // Anonymous providers: no config gating, unlike the TMDB sweeps. Manual
  // trigger: POST /music/metadata/refresh and POST /books/metadata/refresh.
  await queue.upsertJobScheduler(
    JOB_NAMES.musicMetadataRefresh,
    { every: MUSIC_METADATA_REFRESH_INTERVAL_MS },
    {
      name: JOB_NAMES.musicMetadataRefresh,
      data: { daily: true },
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  await queue.upsertJobScheduler(
    JOB_NAMES.booksMetadataRefresh,
    { every: BOOKS_METADATA_REFRESH_INTERVAL_MS },
    {
      name: JOB_NAMES.booksMetadataRefresh,
      data: { daily: true },
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );

  return {
    queue,
    enqueue,
    async close() {
      // Abort first: a running sweep checks the signal between two titles and
      // returns its partial summary, so the shutdown does not wait it out.
      shutdown.abort();
      await worker.close();
      await queue.close();
    },
  };
}