import {
  createBooksRefreshStore,
  runBooksMetadataRefresh,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import {
  createMusicRefreshStore,
  runMusicMetadataRefresh,
  runMusicReleaseGroupBackfill,
  type MusicMetadataProvider,
} from '@mediarr/module-music';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  describeJobFailure,
  JOB_NAMES,
  METADATA_REFRESH_QUEUE_NAME,
  type connectionOptionsFromUrl,
  type JobName,
} from '@mediarr/queue';
import { refreshAddedAlbums } from '../library-identify/added-titles.js';
import type { Logger } from '../lib/logger.js';
import { createAddedAlbumsPosition, runAddedAlbumsRefresh } from './added-albums.js';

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
 * it hold the process through the whole run (#596 review). A run that ended
 * early because the provider did not answer gets one more attempt ten
 * minutes later instead of waiting for the next day (#596 review, the
 * identify job's #687 rule).
 */

/** How often the background sweeps refresh music and books metadata (#596). */
const MUSIC_METADATA_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const BOOKS_METADATA_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * When a run that ended early because the provider did not answer is tried
 * again (#596 review): three provider-down answers in a row end the run —
 * while MusicBrainz or OpenLibrary is down, every further title would fail
 * the same way — and the data check met many 503 answers, so ending until
 * the next day would leave the library dateless for hours. Ten minutes, as
 * the identify job waits after its own early end (#687).
 */
const RETRY_MS = 10 * 60 * 1000;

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

/** Whether a run takes only the albums that are new, as those after a library scan do. */
function isAddedRun(job: { data?: unknown }): boolean {
  const data = job.data as { added?: boolean } | null | undefined;
  return data?.added === true;
}

/** Enqueues a music/books metadata-refresh job and returns the job id. */
export type MetadataRefreshEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: {
    jobId?: string;
    deduplication?: { id: string; keepLastIfActive: boolean };
    delay?: number;
    removeOnComplete?: boolean;
    removeOnFail?: boolean;
  },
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
  onAlbumsMatched,
  logger,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  musicMetadataProvider: MusicMetadataProvider;
  booksMetadataProvider: BooksMetadataProvider;
  /** After albums got their release group: their covers can be asked for now (#644). */
  onAlbumsMatched: () => Promise<void>;
  logger: Logger;
}): Promise<MetadataRefresh> {
  const queue = createQueue(connection, METADATA_REFRESH_QUEUE_NAME);
  const enqueue: MetadataRefreshEnqueue = async (jobName, data, opts) =>
    String((await queue.add(jobName, data, opts)).id);
  const shutdown = new AbortController();
  const addedAlbums = createAddedAlbumsPosition(redis);
  // Before the first scan can add any: the position starts at the present.
  await addedAlbums.read();
  // One retry timer per job name: a run that ended early because the
  // provider did not answer gets one more attempt RETRY_MS later (#596
  // review). A run starting for that job supersedes its pending retry —
  // the identify job's rule (#687), the metadata-refresh form of it.
  // The runs after a library scan have one apart: they ask for a few albums,
  // and must not take the place of a daily run that waits for its retry.
  const retryTimers = new Map<string, NodeJS.Timeout>();
  const retryKeyOf = (jobName: JobName, data: unknown) =>
    isAddedRun({ data }) ? `${jobName}:added` : jobName;

  function cancelRetry(jobName: JobName, data: unknown): void {
    const key = retryKeyOf(jobName, data);
    const pending = retryTimers.get(key);
    if (pending !== undefined) {
      clearTimeout(pending);
      retryTimers.delete(key);
    }
  }

  function scheduleRetry(jobName: JobName, data: unknown): void {
    cancelRetry(jobName, data);
    const key = retryKeyOf(jobName, data);
    retryTimers.set(
      key,
      setTimeout(() => {
        retryTimers.delete(key);
        void queue
          .add(jobName, data, { removeOnComplete: true, removeOnFail: true })
          .catch((error) => {
            logger.warn(
              describeJobFailure(undefined, error),
              'Metadata refresh retry did not start',
            );
          });
      }, RETRY_MS),
    );
  }

  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.musicMetadataRefresh]: async (job) => {
        cancelRetry(JOB_NAMES.musicMetadataRefresh, job.data);
        const musicStore = createMusicRefreshStore(db);
        if (isAddedRun(job)) {
          const result = await runAddedAlbumsRefresh({
            store: musicStore,
            provider: musicMetadataProvider,
            position: addedAlbums,
            onAlbumsMatched,
            logger,
            signal: shutdown.signal,
          });
          // Behind the jobs that wait already, so that they get their turn.
          if (result === 'more') await refreshAddedAlbums(enqueue);
          if (result === 'unanswered') scheduleRetry(JOB_NAMES.musicMetadataRefresh, job.data);
          return;
        }
        // The ids that follow (#642): the albums identification filled from
        // tags get their release groups here — one search per album, clear
        // matches only — ahead of the date refresh, so an album matched
        // here gets its calendar date in the same run (the date sweep asks
        // for every matched album, the newly matched ones included).
        // The daily run takes only its share of them (#714 review).
        const isDaily = refreshCutoffDay(job) !== undefined;
        const backfill = await runMusicReleaseGroupBackfill(musicStore, musicMetadataProvider, {
          signal: shutdown.signal,
          day: isDaily ? new Date() : undefined,
        });
        logger.info(backfill, 'Music release-group backfill completed');
        if (backfill.albumsMatched > 0 && !shutdown.signal.aborted) await onAlbumsMatched();
        const summary = await runMusicMetadataRefresh(
          musicStore,
          musicMetadataProvider,
          // The shutdown signal stops the sweep between two albums (#596
          // review); the daily scope asks only for recent or future dates.
          { signal: shutdown.signal, cutoffDay: refreshCutoffDay(job) },
        );
        logger.info(summary, 'Music metadata refresh completed');
        // A provider-down early end waits ten minutes, not a day (#596
        // review) — except during a shutdown, which the next boot's
        // scheduler picks up from. Either sweep's early end is one.
        const ended = backfill.endedReason ?? summary.endedReason;
        if (ended !== undefined && !shutdown.signal.aborted) {
          scheduleRetry(JOB_NAMES.musicMetadataRefresh, job.data);
        }
      },
      [JOB_NAMES.booksMetadataRefresh]: async (job) => {
        cancelRetry(JOB_NAMES.booksMetadataRefresh, job.data);
        const summary = await runBooksMetadataRefresh(
          createBooksRefreshStore(db),
          booksMetadataProvider,
          // The same signal and scope as the music sweep (#596 review).
          { signal: shutdown.signal, cutoffDay: refreshCutoffDay(job) },
        );
        logger.info(summary, 'Books metadata refresh completed');
        if (summary.endedReason !== undefined && !shutdown.signal.aborted) {
          scheduleRetry(JOB_NAMES.booksMetadataRefresh, job.data);
        }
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

  // Goes on where the last shutdown cut it off.
  await refreshAddedAlbums(enqueue);

  return {
    queue,
    enqueue,
    async close() {
      // Abort first: a running sweep checks the signal between two titles and
      // returns its partial summary, so the shutdown does not wait it out.
      shutdown.abort();
      // A pending provider-down retry dies with the process: the next boot's
      // scheduler starts a run right away and picks the titles up (#596).
      for (const timer of retryTimers.values()) {
        clearTimeout(timer);
      }
      retryTimers.clear();
      await worker.close();
      await queue.close();
    },
  };
}