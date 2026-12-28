import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from '../lib/logger.js';
import { MediaFileError } from '../media-files/access.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import type { FileReader } from './reader.js';
import type { FileDetailsStore } from './store.js';

const PAGE_SIZE = 100;
/** The shortest rest between two files. */
const MIN_REST_MS = 50;

export interface FileReadingSummary {
  read: number;
  /** Damaged and the like; the reason is stored with each. */
  unreadable: number;
  /** Not there any more, or not reachable: for the next scan to sort out. */
  skipped: number;
  /** Root folders that did not answer; the next run tries them again. */
  foldersStopped: number;
}

export interface FileReadingDeps {
  store: Pick<FileDetailsStore, 'folders' | 'unread'>;
  reader: Pick<FileReader, 'read'>;
  logger: Pick<Logger, 'info' | 'warn'>;
  signal: AbortSignal;
  /**
   * Where each root folder stopped answering, by its id; kept between runs. The
   * next one starts after that file: it may be the only one that hangs, and
   * would keep every file after it from being read.
   */
  stoppedAt?: Map<string, string>;
  now?: () => Date;
  rest?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Reads every file that was not read yet, one after the other (issue #605). Slow
 * on purpose: it rests as long as each file took, so that the disks and the CPU
 * are free at least half of the time. The table knows which files are left, so a
 * run that is cut off needs no other memory.
 */
export async function runFileReading({
  store,
  reader,
  logger,
  signal,
  stoppedAt = new Map(),
  now = () => new Date(),
  rest = (ms, abort) => sleep(ms, undefined, { signal: abort }),
}: FileReadingDeps): Promise<FileReadingSummary> {
  const summary: FileReadingSummary = { read: 0, unreadable: 0, skipped: 0, foldersStopped: 0 };

  /** False when the folder does not answer. */
  async function readFolder(rootFolderId: string): Promise<boolean> {
    let after = stoppedAt.get(rootFolderId) ?? null;
    let fromStart = after === null;
    stoppedAt.delete(rootFolderId);
    for (;;) {
      const files = await store.unread({ rootFolderId, after, limit: PAGE_SIZE, now: now() });
      for (const file of files) {
        signal.throwIfAborted();
        const startedAt = performance.now();
        try {
          const result = await reader.read(file, { background: true, signal });
          if ('details' in result) summary.read += 1;
          else summary.unreadable += 1;
        } catch (error) {
          if (!(error instanceof MediaFileError)) throw error;
          if (error.code === 'folder_unresponsive' || error.code === 'folder_busy') {
            stoppedAt.set(rootFolderId, file.path);
            return false;
          }
          summary.skipped += 1;
        }
        await rest(Math.max(MIN_REST_MS, performance.now() - startedAt), signal);
      }
      if (files.length === PAGE_SIZE) {
        after = files.at(-1)!.path;
      } else if (fromStart) {
        return true;
      } else {
        // Now the files up to the one where the last run stopped.
        fromStart = true;
        after = null;
      }
    }
  }

  try {
    for (const { id } of await store.folders()) {
      if (await readFolder(id)) continue;
      summary.foldersStopped += 1;
      logger.warn({ rootFolderId: id }, 'Reading media files: the root folder does not answer');
    }
    logger.info(summary, 'Reading media files completed');
  } catch (error) {
    if (signal.aborted) {
      logger.info(summary, 'Reading media files interrupted by the shutdown');
    } else if (error instanceof ToolMissingError) {
      logger.warn({ code: error.code }, 'Media files cannot be read: ffprobe is not installed');
    } else {
      throw error;
    }
  }
  return summary;
}
