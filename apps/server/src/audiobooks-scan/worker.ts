import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  AUDIOBOOK_SCAN_QUEUE_NAME,
  createQueue,
  createWorker,
  describeJobFailure,
  JOB_NAMES,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { runAudiobookScans } from './job.js';
import { createAudiobookSettingsStore } from './settings.js';
import { createAudiobookScanStore } from './store.js';

/** The fixed dedupe job id (#404), as for the module imports (#289). */
export const AUDIOBOOK_SCAN_DEDUPE_ID = 'audiobooks-scan';

export interface AudiobookScans {
  /** For the system stats, which count the jobs of every queue. */
  queue: ReturnType<typeof createQueue>;
  /** Groups the audiobook root folders' files; a failure is logged, not thrown. */
  start(): Promise<void>;
  /** Ends a running job instead of waiting for it. */
  close(): Promise<void>;
}

/**
 * The queue and worker for the audiobook grouping (#404), apart from the
 * shared ones like the scans (#637) and the identification (#640): grouping
 * a whole library writes the module's rows for every book it finds, and
 * the shared worker runs two jobs at a time — a large library's grouping
 * must not hold up health checks and downloads behind it. It walks no
 * folder: the library scans (#661) record the files, and this groups their
 * rows.
 */
export async function startAudiobookScans({
  db,
  redis,
  connection,
  monitor,
  logger,
}: {
  db: MediarrDb;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  monitor: RootFolderMonitor;
  logger: Logger;
}): Promise<AudiobookScans> {
  const store = createAudiobookScanStore(db);
  const settings = createAudiobookSettingsStore(db);
  const rootFolders = createRootFolderStore(db);
  const queue = createQueue(connection, AUDIOBOOK_SCAN_QUEUE_NAME);
  const shutdown = new AbortController();
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.audiobooksScan]: async () => {
        await runAudiobookScans(
          { store, settings, rootFolders, monitor, logger },
          shutdown.signal,
        );
      },
    },
    // One at a time: a second run would race the first's rows, the way the
    // identification's worker is (#640).
    1,
    AUDIOBOOK_SCAN_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  // The system stats list this job with those of the shared worker (#514).
  attachJobOutcomeRecording(worker, { redis, logger });

  async function start(): Promise<void> {
    try {
      await queue.add(JOB_NAMES.audiobooksScan, {}, {
        // While one runs, further requests become a single run after it —
        // the grouping reads the table, so the later one sees the earlier
        // one's files (#289's posture).
        deduplication: { id: AUDIOBOOK_SCAN_DEDUPE_ID, keepLastIfActive: true },
        removeOnComplete: true,
        removeOnFail: true,
      });
    } catch (error) {
      logger.warn(describeJobFailure(undefined, error), 'Audiobook scan did not start');
    }
  }

  // No boot-time run: the grouping follows scans of audiobook folders only
  // (#404 review). The rows it wrote last run persist, so a restart leaves
  // the library as the last scan left it, and a scan that resumes after an
  // interruption re-triggers it through the library scan's onScanned.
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