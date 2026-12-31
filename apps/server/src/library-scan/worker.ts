import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  describeJobFailure,
  JOB_NAMES,
  LIBRARY_SCAN_QUEUE_NAME,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import type { FsGate } from '../media-files/fs-gate.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import { createRootFolderStore } from '../root-folders/store.js';
import {
  createLibraryScanControl,
  createLibraryScanTrigger,
  resumeLibraryScans,
  runLibraryScan,
  type LibraryScanControl,
  type LibraryScanEnqueue,
  type LibraryScanTrigger,
} from './jobs.js';
import { runLibraryScanSweep } from './schedule.js';
import { createLibraryScanner, type ScanRequest } from './scanner.js';
import { createLibraryScanStore } from './store.js';

export interface LibraryScans {
  /** For the system stats, which count the jobs of every queue. */
  queue: ReturnType<typeof createQueue>;
  trigger: LibraryScanTrigger;
  control: LibraryScanControl;
  /** Ends a running scan instead of waiting for it: it can take hours. */
  close(): Promise<void>;
}

/** The queue and worker for scans (issue #637), apart from the shared ones. */
export async function startLibraryScans({
  db,
  redis,
  connection,
  gate,
  monitor,
  logger,
  onScanned,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  gate: FsGate;
  monitor: RootFolderMonitor;
  logger: Logger;
  /**
   * After every scan, also one that stopped: it may have added files. The
   * scanned request comes along, so a caller can tell which root folder
   * ended (#404 review — the audiobook grouping follows only its own).
   */
  onScanned: (request: ScanRequest) => Promise<void>;
}): Promise<LibraryScans> {
  const store = createLibraryScanStore(db);
  const scanner = createLibraryScanner({ store, gate, monitor });
  const queue = createQueue(connection, LIBRARY_SCAN_QUEUE_NAME);
  const enqueue: LibraryScanEnqueue = async (jobName, data, options) =>
    String((await queue.add(jobName, data, options)).id);
  const trigger = createLibraryScanTrigger(enqueue);
  try {
    const resumed = await resumeLibraryScans(store, queue, enqueue);
    if (resumed > 0) logger.info({ resumed }, 'Interrupted library scans start again');
  } catch (error) {
    // Everything else works without it, and an admin can start a scan by hand.
    logger.warn(describeJobFailure(undefined, error), 'Interrupted library scans did not start again');
  }
  const shutdown = new AbortController();
  const control = createLibraryScanControl({
    // `prioritized` and `delayed` stay empty: scans have neither.
    waiting: () => queue.getJobs(['waiting']),
    // BullMQ keeps the request that came in meanwhile under this key, and has
    // no call of its own to take it back.
    forgetNext: async (id) => {
      await redis.del(queue.toKey(`dn:${id}`));
    },
    endCutOff: (rootFolderId) => store.endCutOff(rootFolderId, new Date()),
  });
  const rootFolders = createRootFolderStore(db);
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.rootFolderScan]: async (job) => {
        const request = job.data as ScanRequest;
        await control.track(request, (stopped, onProgress) =>
          runLibraryScan(request, {
            scanner,
            trigger,
            logger,
            signal: AbortSignal.any([shutdown.signal, stopped]),
            onProgress,
          }),
        );
        await onScanned(request);
      },
      // The scheduled sweep (#647): a scan of every root folder, the way the
      // manual trigger answers. The scheduler that fires it lives on this
      // queue, re-applied from the settings at boot and after every change.
      [JOB_NAMES.libraryScanSweep]: async () => {
        await runLibraryScanSweep({ rootFolders, trigger, logger });
      },
    },
    // One at a time: the scanner relies on it, and most disks prefer it.
    1,
    LIBRARY_SCAN_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  // The system stats list this job with those of the shared worker (#514).
  attachJobOutcomeRecording(worker, { redis, logger });
  return {
    queue,
    trigger,
    control,
    async close() {
      shutdown.abort();
      await worker.close();
      await queue.close();
    },
  };
}
