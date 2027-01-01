import { Queue, WaitingError, Worker, type ConnectionOptions, type Job } from 'bullmq';

export * from './connection.js';
export * from './job-failure.js';
export * from './job-outcomes.js';
export * from './retired-jobs.js';

export const MEDIARR_QUEUE_NAME = 'mediarr';
/**
 * Scans have a queue and worker of their own (issue #637): one can take hours,
 * and two of them would hold up every job of the shared worker. Other work on
 * whole libraries of files should get its own queue in the same way.
 */
export const LIBRARY_SCAN_QUEUE_NAME = 'mediarr-library-scan';
/**
 * Long jobs that open media files, one after the other (issue #605). Apart from
 * the scans: a first read of a library takes far longer than a scan of it.
 */
export const MEDIA_FILE_QUEUE_NAME = 'mediarr-media-files';
/**
 * Searches that somebody is waiting for (issue #595): behind an import or a
 * sync on the shared worker, a click would seem to do nothing.
 */
export const WANTED_GET_QUEUE_NAME = 'mediarr-wanted-get';
/**
 * Identification of the files in the root folders (issue #640): provider
 * calls pace a library-wide run far longer than a scan of it. Apart from the
 * media-file queue — it opens no media files, only the sidecar tag files
 * beside them.
 */
export const LIBRARY_IDENTIFY_QUEUE_NAME = 'mediarr-library-identify';
/**
 * The music and books metadata refreshes (#596 review): an album or an
 * edition is one provider call each, and a large library makes the sweep run
 * for hours — on the shared worker that holds up every other job for the
 * whole run. Apart from the shared ones, the way the scans (#637) and the
 * identification (#640) are.
 */
export const METADATA_REFRESH_QUEUE_NAME = 'mediarr-metadata-refresh';
/**
 * Audiobook grouping (#404): grouping the files a scan recorded into books
 * writes the module's rows for a whole library. The shared worker runs two
 * jobs at a time, so it must not hold up health checks and downloads; apart
 * from the shared ones, the way the scans (#637) and the identification
 * (#640) are. It walks no folder — the library scans (#661) do that.
 */
export const AUDIOBOOK_SCAN_QUEUE_NAME = 'mediarr-audiobook-scan';
/**
 * Finding covers (issue #644): the providers are asked slowly, so a first run
 * over a large library takes hours.
 */
export const ARTWORK_QUEUE_NAME = 'mediarr-artwork';
/**
 * Email (issue #442): a mail server that does not answer holds a worker for
 * minutes, which must not keep an import waiting.
 */
export const EMAIL_QUEUE_NAME = 'mediarr-email';
/** Every queue there is; a restore empties them all. */
export const QUEUE_NAMES = [
  MEDIARR_QUEUE_NAME,
  LIBRARY_SCAN_QUEUE_NAME,
  MEDIA_FILE_QUEUE_NAME,
  WANTED_GET_QUEUE_NAME,
  LIBRARY_IDENTIFY_QUEUE_NAME,
  METADATA_REFRESH_QUEUE_NAME,
  AUDIOBOOK_SCAN_QUEUE_NAME,
  ARTWORK_QUEUE_NAME,
  EMAIL_QUEUE_NAME,
] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

export const JOB_NAMES = {
  indexerHealth: 'indexer.health',
  downloadClientHealth: 'download-client.health',
  rootFolderCheck: 'root-folder.check',
  downloadImport: 'download.import',
  tvWantedSearch: 'tv.wanted-search',
  tvMetadataRefresh: 'tv.metadata-refresh',
  tvRegrade: 'tv.regrade',
  movieWantedSearch: 'movie.wanted-search',
  movieMetadataRefresh: 'movie.metadata-refresh',
  movieRegrade: 'movie.regrade',
  musicMetadataRefresh: 'music.metadata-refresh',
  musicRegrade: 'music.regrade',
  musicWantedSearch: 'music.wanted-search',
  booksMetadataRefresh: 'books.metadata-refresh',
  booksRegrade: 'books.regrade',
  booksWantedSearch: 'books.wanted-search',
  backupCreate: 'backup.create',
  statsSnapshot: 'stats.snapshot',
  rootFolderScan: 'root-folder.scan',
  /** The scheduled sweep (#647): a scan of every root folder, on its schedule. */
  libraryScanSweep: 'library-scan.sweep',
  mediaFileRead: 'media-file.read',
  wantedGet: 'wanted.get',
  libraryFileIdentify: 'library-file.identify',
  /** Groups the files a scan recorded into audiobook books (#404). */
  audiobooksScan: 'audiobooks.scan',
  artworkRefresh: 'artwork.refresh',
  /** Sends one book to one e-reader (#442). */
  bookSend: 'book.send',
} as const;
export type JobName = (typeof JOB_NAMES)[keyof typeof JOB_NAMES];

export type JobHandler = (job: Job) => Promise<void>;

/**
 * For a handler that a shutdown cuts off: puts its job back, to run again after
 * the restart, without using up one of its attempts. Never returns; let what it
 * throws through, it tells the worker.
 */
export async function putBack(job: Job): Promise<never> {
  await job.moveToWait(job.token);
  throw new WaitingError();
}

export function createQueue(
  connection: ConnectionOptions,
  name: QueueName = MEDIARR_QUEUE_NAME,
) {
  return new Queue(name, { connection });
}

export function createWorker(
  connection: ConnectionOptions,
  handlers: Partial<Record<JobName, JobHandler>>,
  concurrency = 2,
  name: QueueName = MEDIARR_QUEUE_NAME,
) {
  return new Worker(
    name,
    async (job) => {
      const handler = handlers[job.name as JobName];
      if (!handler) {
        throw new Error(`No handler registered for job "${job.name}"`);
      }
      await handler(job);
    },
    // BullMQ workers require blocking-connection semantics.
    { connection: { ...connection, maxRetriesPerRequest: null }, concurrency },
  );
}