import { createHash } from 'node:crypto';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import type { LibraryScanner, ScanProgress, ScanRequest } from './scanner.js';
import type { LibraryScanStore } from './store.js';
import { STOPPED_BY_ADMIN } from './scanner.js';
import { ScanAborted } from './walk.js';

export interface LibraryScanJobOptions {
  deduplication: { id: string; keepLastIfActive: boolean };
  removeOnComplete: boolean;
  removeOnFail: boolean;
}

/** Adds a job to the queue for scans, never to the shared one. */
export type LibraryScanEnqueue = (
  jobName: JobName,
  data: ScanRequest,
  options: LibraryScanJobOptions,
) => Promise<string>;

/** Starts scans of root folders (issue #637); each answers with the job id. */
export interface LibraryScanTrigger {
  scan(rootFolderId: string): Promise<string>;
  /** One folder, relative to the root folder: after an import, or a change noticed there. */
  scanFolder(rootFolderId: string, folder: string): Promise<string>;
  /** Scans again, and marks up to this many files as missing without asking. */
  confirmMissing(rootFolderId: string, missing: number): Promise<string>;
}

/**
 * A request joins the same one that is still waiting; one that meets a running
 * scan gets a single run after it, as for the module imports (#289).
 */
export function createLibraryScanTrigger(enqueue: LibraryScanEnqueue): LibraryScanTrigger {
  return {
    scan: (rootFolderId) => addScan(enqueue, { rootFolderId }),
    scanFolder: (rootFolderId, folder) => addScan(enqueue, { rootFolderId, folder }),
    confirmMissing: (rootFolderId, confirmedMissing) =>
      addScan(enqueue, { rootFolderId, confirmedMissing }),
  };
}

function scanIdOf(request: ScanRequest): string {
  let id = `root-folder-scan-${request.rootFolderId}`;
  if (request.confirmedMissing !== undefined) id += '-confirmed';
  if (request.folder !== undefined) {
    id += `-in-${createHash('sha256').update(request.folder).digest('hex').slice(0, 16)}`;
  }
  return id;
}

function addScan(enqueue: LibraryScanEnqueue, request: ScanRequest): Promise<string> {
  return enqueue(JOB_NAMES.rootFolderScan, request, {
    deduplication: { id: scanIdOf(request), keepLastIfActive: true },
    removeOnComplete: true,
    removeOnFail: true,
  });
}

export async function runLibraryScan(
  request: ScanRequest,
  {
    scanner,
    trigger,
    logger,
    signal,
    onProgress,
  }: {
    scanner: LibraryScanner;
    trigger: LibraryScanTrigger;
    logger: Pick<Logger, 'info' | 'warn'>;
    signal: AbortSignal;
    onProgress?: (progress: ScanProgress) => void;
  },
): Promise<void> {
  const { rootFolderId } = request;
  const isWhole = (request.folder ?? '') === '';
  try {
    const result = await scanner.scan(request, signal, onProgress);
    if (result === null) {
      logger.info({ rootFolderId }, 'Library scan skipped: the root folder no longer exists');
      return;
    }
    const details = { rootFolderId, isWhole, ...result.counts };
    if (result.reason === null) {
      logger.info(details, 'Library scan completed');
      return;
    }
    if (result.reason === 'stopped_by_admin') {
      logger.info(details, 'Library scan stopped by an admin');
      return;
    }
    logger.warn({ ...details, reason: result.reason }, 'Library scan stopped');
    // Only the scan of a whole root folder is kept for an admin to see.
    if (!isWhole) await trigger.scan(rootFolderId);
  } catch (error) {
    if (!(error instanceof ScanAborted)) throw error;
    logger.info({ rootFolderId }, 'Library scan interrupted by the shutdown');
    // The job ends here, and `library_scans` knows neither the folder nor the
    // confirmed number. BullMQ adds the same request again once this one ended.
    await requestAgain(trigger, request);
  }
}

function requestAgain(
  trigger: LibraryScanTrigger,
  { rootFolderId, folder, confirmedMissing }: ScanRequest,
): Promise<string> {
  if (folder !== undefined) return trigger.scanFolder(rootFolderId, folder);
  if (confirmedMissing !== undefined) return trigger.confirmMissing(rootFolderId, confirmedMissing);
  return trigger.scan(rootFolderId);
}

export interface WaitingScan {
  data: unknown;
  remove(): Promise<unknown>;
}

/** The queue as stopping a scan needs it. */
export interface LibraryScanControlQueue {
  waiting(): Promise<WaitingScan[]>;
  /** Forgets the request that would start again once the running one ends. */
  forgetNext(deduplicationId: string): Promise<void>;
  /** Ends what is stored of a scan that was cut off, or the next start would run it again. */
  endCutOff(rootFolderId: string): Promise<void>;
}

/** What is going on with the scans of whole root folders, and ending them (issue #645). */
export interface LibraryScanControl {
  /** The scan that is running now; null when none is, or only one of a single folder. */
  running(): { rootFolderId: string; progress: ScanProgress } | null;
  /** The root folders whose scan has to wait for another one. */
  waiting(): Promise<Set<string>>;
  /** Ends the scan of the root folder, also one that waits; false when there is none. */
  stop(rootFolderId: string): Promise<boolean>;
}

const isWholeScan = (data: unknown): data is ScanRequest => {
  // The scheduled sweep is in the same queue, and has no root folder.
  const { rootFolderId, folder = '' } = (data ?? {}) as Partial<ScanRequest>;
  return rootFolderId !== undefined && folder === '';
};

export function createLibraryScanControl(queue: LibraryScanControlQueue): LibraryScanControl & {
  /** Runs one scan so that it can be watched and stopped. */
  track<T>(
    request: ScanRequest,
    run: (signal: AbortSignal, onProgress: (progress: ScanProgress) => void) => Promise<T>,
  ): Promise<T>;
} {
  let current: { request: ScanRequest; progress: ScanProgress; stop: AbortController } | null =
    null;
  const waitingScans = async () => (await queue.waiting()).filter(({ data }) => isWholeScan(data));

  return {
    async track(request, run) {
      const mine: NonNullable<typeof current> = {
        request,
        progress: { checked: 0, total: null },
        stop: new AbortController(),
      };
      current = mine;
      try {
        return await run(mine.stop.signal, (progress) => {
          mine.progress = progress;
        });
      } finally {
        current = null;
      }
    },

    running: () =>
      current !== null && isWholeScan(current.request)
        ? { rootFolderId: current.request.rootFolderId, progress: current.progress }
        : null,

    async waiting() {
      return new Set(
        (await waitingScans()).map(({ data }) => (data as ScanRequest).rootFolderId),
      );
    },

    async stop(rootFolderId) {
      let stopped = false;
      for (const job of await waitingScans()) {
        if ((job.data as ScanRequest).rootFolderId !== rootFolderId) continue;
        try {
          await job.remove();
          stopped = true;
        } catch {
          // It started just now, and is stopped below.
        }
      }
      if (
        current !== null &&
        isWholeScan(current.request) &&
        current.request.rootFolderId === rootFolderId
      ) {
        const { request, stop } = current;
        await queue.forgetNext(scanIdOf(request));
        stop.abort(STOPPED_BY_ADMIN);
        stopped = true;
      } else if (stopped) {
        await queue.endCutOff(rootFolderId);
      }
      return stopped;
    },
  };
}

/** What the start of the server needs of the queue for scans; BullMQ's has it. */
export interface LibraryScanQueue {
  getJobs(states: Array<'active' | 'waiting'>): Promise<Array<{ data: unknown }>>;
  obliterate(options: { force: boolean }): Promise<void>;
}

/**
 * Starts the scans again that the last shutdown, or a crash, cut off. Call it
 * before the worker starts: a job that was running in a crash keeps its lock,
 * and BullMQ gives it back only after about a minute. This process has the only
 * worker, so what is in the queue now belongs to nobody and is added anew.
 */
export async function resumeLibraryScans(
  store: Pick<LibraryScanStore, 'scans'>,
  queue: LibraryScanQueue,
  enqueue: LibraryScanEnqueue,
): Promise<number> {
  const queued = (await queue.getJobs(['active', 'waiting'])).map(({ data }) => data as ScanRequest);
  // One scan is enough: a second one right after it would count what the first
  // one marks as missing as gone.
  const isQueued = (id: string) =>
    queued.some(({ rootFolderId, folder }) => rootFolderId === id && (folder ?? '') === '');
  const requests = [
    ...queued,
    ...(await store.scans())
      .filter(({ status, rootFolderId }) => status === 'running' && !isQueued(rootFolderId))
      .map(({ rootFolderId }) => ({ rootFolderId })),
  ];
  if (requests.length === 0) return 0;
  await queue.obliterate({ force: true });
  for (const request of requests) await addScan(enqueue, request);
  return requests.length;
}
