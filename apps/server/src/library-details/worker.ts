import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  describeJobFailure,
  JOB_NAMES,
  MEDIA_FILE_QUEUE_NAME,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { createMediaFileAccess } from '../media-files/access.js';
import type { FsGate } from '../media-files/fs-gate.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createProbe } from './ffprobe.js';
import { runFileReading } from './job.js';
import { createFileReader } from './reader.js';
import { createFileDetailsStore } from './store.js';

/** Finds what an earlier run left out because a disk did not answer. */
const INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface FileReading {
  /** For the system stats, which count the jobs of every queue. */
  queue: ReturnType<typeof createQueue>;
  /** Reads the files that are new or changed; a failure is logged, not thrown. */
  start(): Promise<void>;
  /** Ends a running job instead of waiting for it. */
  close(): Promise<void>;
}

/** The queue and worker for reading media files (issue #605). */
export async function startFileReading({
  db,
  redis,
  connection,
  gate,
  logger,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  gate: FsGate;
  logger: Logger;
}): Promise<FileReading> {
  const store = createFileDetailsStore(db);
  const reader = createFileReader({
    store,
    access: createMediaFileAccess({ rootFolderStore: createRootFolderStore(db), gate }),
    probe: createProbe(),
  });
  const queue = createQueue(connection, MEDIA_FILE_QUEUE_NAME);
  const shutdown = new AbortController();
  const stoppedAt = new Map<string, string>();
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.mediaFileRead]: async () => {
        await runFileReading({ store, reader, logger, signal: shutdown.signal, stoppedAt });
      },
    },
    // One file at a time, whatever other jobs join this queue.
    1,
    MEDIA_FILE_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  attachJobOutcomeRecording(worker, { redis, logger });

  async function start(): Promise<void> {
    try {
      await queue.add(
        JOB_NAMES.mediaFileRead,
        {},
        {
          // While one runs, further requests become a single run after it: it
          // may be past the folder that has new files.
          deduplication: { id: JOB_NAMES.mediaFileRead, keepLastIfActive: true },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (error) {
      logger.warn(describeJobFailure(undefined, error), 'Reading media files did not start');
    }
  }

  await queue.upsertJobScheduler(
    JOB_NAMES.mediaFileRead,
    { every: INTERVAL_MS },
    {
      name: JOB_NAMES.mediaFileRead,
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
      await worker.close();
      await queue.close();
    },
  };
}
