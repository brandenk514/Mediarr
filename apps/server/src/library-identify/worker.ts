import {
  createMovieImportStore,
  identifyMovieFile,
  promoteSurvivingVersions,
  type MovieFileEvidence,
  type MovieMetadataProvider,
} from '@mediarr/module-movies';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  describeJobFailure,
  JOB_NAMES,
  LIBRARY_IDENTIFY_QUEUE_NAME,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { createMediaFileAccess } from '../media-files/access.js';
import type { FsGate } from '../media-files/fs-gate.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { runLibraryIdentify } from './job.js';
import { createNfoReader } from './nfo-reader.js';
import { createLibraryIdentifyStore } from './store.js';

/** Finds what an earlier run left waiting (#640): the provider was down, or files came with a manual scan. */
const INTERVAL_MS = 6 * 60 * 60 * 1000;
/** After a run that ended early because the provider did not answer. */
const RETRY_MS = 10 * 60 * 1000;

export interface LibraryIdentify {
  /** For the system stats, which count the jobs of every queue. */
  queue: ReturnType<typeof createQueue>;
  /** Identifies the files that are new or unsettled; a failure is logged, not thrown. */
  start(): Promise<void>;
  /** Ends a running job instead of waiting for it. */
  close(): Promise<void>;
}

/**
 * The queue and worker for file identification (M25, issue #640), apart from
 * the shared ones like the scans (#637) and the file reading (#605): it can
 * take a while — every unsettled file is a provider call at worst — and the
 * shared worker runs two jobs at a time.
 */
export async function startLibraryIdentify({
  db,
  redis,
  connection,
  gate,
  metadataProvider,
  logger,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  gate: FsGate;
  /** Null without a TMDB API key (#640): files are created from their names then. */
  metadataProvider: MovieMetadataProvider | null;
  logger: Logger;
}): Promise<LibraryIdentify> {
  const store = createLibraryIdentifyStore(db);
  const movies = createMovieImportStore(db);
  const movieIdentify = (evidence: MovieFileEvidence) =>
    identifyMovieFile({ store: movies, metadataProvider }, evidence);
  const readNfo = createNfoReader({
    access: createMediaFileAccess({ rootFolderStore: createRootFolderStore(db), gate }),
    store,
    logger,
  });
  const queue = createQueue(connection, LIBRARY_IDENTIFY_QUEUE_NAME);
  const shutdown = new AbortController();
  let retry: NodeJS.Timeout | undefined;
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.libraryFileIdentify]: async () => {
        clearTimeout(retry);
        const { endedReason } = await runLibraryIdentify({
          store,
          movieIdentify,
          promoteVersions: () => promoteSurvivingVersions(movies),
          readNfo,
          logger,
          signal: shutdown.signal,
        });
        // A rejected key stays rejected until a restart, which starts a run.
        if (endedReason !== undefined && endedReason !== 'unauthorized' && !shutdown.signal.aborted) {
          retry = setTimeout(() => void start(), RETRY_MS);
        }
      },
    },
    // One at a time: identification writes the same rows an import and a
    // person's identify write, and a second run would race them.
    1,
    LIBRARY_IDENTIFY_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  // The system stats list this job with those of the shared worker (#514).
  attachJobOutcomeRecording(worker, { redis, logger });

  async function start(): Promise<void> {
    try {
      await queue.add(JOB_NAMES.libraryFileIdentify, {}, {
        // While one runs, further requests become a single run after it: the
        // table knows which files are left (#640).
        deduplication: { id: JOB_NAMES.libraryFileIdentify, keepLastIfActive: true },
        removeOnComplete: true,
        removeOnFail: true,
      });
    } catch (error) {
      logger.warn(describeJobFailure(undefined, error), 'Library identification did not start');
    }
  }

  await queue.upsertJobScheduler(
    JOB_NAMES.libraryFileIdentify,
    { every: INTERVAL_MS },
    {
      name: JOB_NAMES.libraryFileIdentify,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Goes on where the last shutdown cut it off.
  await start();
  return {
    queue,
    start,
    async close() {
      shutdown.abort();
      clearTimeout(retry);
      await worker.close();
      await queue.close();
    },
  };
}