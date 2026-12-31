import type { MediarrDb } from '@mediarr/db';
import type { BooksMetadataProvider } from '@mediarr/module-books';
import type { Redis } from 'ioredis';
import {
  ARTWORK_QUEUE_NAME,
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  describeJobFailure,
  JOB_NAMES,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { createMediaFileAccess } from '../media-files/access.js';
import type { FsGate } from '../media-files/fs-gate.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createArtworkCache } from './cache.js';
import { runArtwork } from './job.js';
import { createCoverProvider } from './provider.js';
import { createArtworkStore } from './store.js';

/** Finds pictures that people put into folders, and asks providers that were down. */
const INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface ArtworkWorker {
  /** For the system stats, which count the jobs of every queue. */
  queue: ReturnType<typeof createQueue>;
  /** Looks for what is missing; a failure is logged, not thrown. */
  start(): Promise<void>;
  /** Ends a running job instead of waiting for it. */
  close(): Promise<void>;
}

/** The queue and worker that find covers (issue #644). */
export async function startArtwork({
  db,
  redis,
  connection,
  gate,
  folder,
  booksMetadataProvider,
  logger,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  gate: FsGate;
  folder: string;
  booksMetadataProvider: BooksMetadataProvider;
  logger: Logger;
}): Promise<ArtworkWorker> {
  const deps = {
    store: createArtworkStore(db),
    cache: createArtworkCache(folder),
    access: createMediaFileAccess({
      rootFolderStore: createRootFolderStore(db),
      gate,
    }),
    provider: createCoverProvider({ books: booksMetadataProvider }),
    logger,
  };
  const queue = createQueue(connection, ARTWORK_QUEUE_NAME);
  const shutdown = new AbortController();
  let isNextWaiting = false;
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.artworkRefresh]: async () => {
        isNextWaiting = false;
        await runArtwork({
          ...deps,
          signal: shutdown.signal,
          isNextWaiting: () => isNextWaiting,
        });
      },
    },
    1,
    ARTWORK_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  attachJobOutcomeRecording(worker, { redis, logger });

  async function start(): Promise<void> {
    isNextWaiting = true;
    try {
      await queue.add(
        JOB_NAMES.artworkRefresh,
        {},
        {
          // While one runs, further requests become a single run after it.
          deduplication: {
            id: JOB_NAMES.artworkRefresh,
            keepLastIfActive: true,
          },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (error) {
      isNextWaiting = false;
      logger.warn(describeJobFailure(undefined, error), 'Finding covers did not start');
    }
  }

  await queue.upsertJobScheduler(
    JOB_NAMES.artworkRefresh,
    { every: INTERVAL_MS },
    {
      name: JOB_NAMES.artworkRefresh,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  await start();
  return {
    queue,
    start,
    async close() {
      shutdown.abort();
      await worker.close();
      await queue.close();
    },
  };
}
