import { createHash } from 'node:crypto';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import type { LibraryScanner, ScanRequest } from './scanner.js';
import type { LibraryScanStore } from './store.js';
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

function addScan(enqueue: LibraryScanEnqueue, request: ScanRequest): Promise<string> {
  let id = `root-folder-scan-${request.rootFolderId}`;
  if (request.confirmedMissing !== undefined) id += '-confirmed';
  if (request.folder !== undefined) {
    id += `-in-${createHash('sha256').update(request.folder).digest('hex').slice(0, 16)}`;
  }
  return enqueue(JOB_NAMES.rootFolderScan, request, {
    deduplication: { id, keepLastIfActive: true },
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
  }: {
    scanner: LibraryScanner;
    trigger: LibraryScanTrigger;
    logger: Pick<Logger, 'info' | 'warn'>;
    signal: AbortSignal;
  },
): Promise<void> {
  const { rootFolderId } = request;
  const isWhole = (request.folder ?? '') === '';
  try {
    const result = await scanner.scan(request, signal);
    if (result === null) {
      logger.info({ rootFolderId }, 'Library scan skipped: the root folder no longer exists');
      return;
    }
    const details = { rootFolderId, isWhole, ...result.counts };
    if (result.reason === null) {
      logger.info(details, 'Library scan completed');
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
