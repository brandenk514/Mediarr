import type { RootFolderState } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { AudiobookReader } from './reader.js';
import type { AudiobookSettingsStore } from './settings.js';
import type { AudiobookScanStore } from './store.js';

/**
 * The audiobook scan's run (#404, #405): group every audiobook root
 * folder's files into books, then read each book's metadata from its
 * files and sidecars. The walk is not here — the library scans
 * (#637/#661) record the files, and this reads their rows — but a root
 * folder the server cannot reach is skipped with a static reason, the way
 * the library scan stops with one: an unmounted or unreadable folder must
 * never flag the whole library as missing (#404).
 */

/** Why the scan skipped a root folder; static codes, as the library scan's reasons (#637). */
export const AUDIOBOOK_SCAN_STOP_REASONS = {
  folder_not_found: 'folder_not_found',
  folder_not_a_directory: 'folder_not_a_directory',
  folder_no_permission: 'folder_no_permission',
  folder_unresponsive: 'folder_unresponsive',
  folder_io_error: 'folder_io_error',
  /** Not checked, or kept from it by other folders that do not answer. */
  folder_not_checked: 'folder_not_checked',
} as const;
export type AudiobookScanStopReason =
  (typeof AUDIOBOOK_SCAN_STOP_REASONS)[keyof typeof AUDIOBOOK_SCAN_STOP_REASONS];

/** The state that answers each reason; `writable` and `read_only` are not in it — they scan. */
const STOP_BY_STATE: Record<
  Exclude<RootFolderState, 'writable' | 'read_only'>,
  AudiobookScanStopReason
> = {
  not_found: AUDIOBOOK_SCAN_STOP_REASONS.folder_not_found,
  not_a_directory: AUDIOBOOK_SCAN_STOP_REASONS.folder_not_a_directory,
  no_permission: AUDIOBOOK_SCAN_STOP_REASONS.folder_no_permission,
  unresponsive: AUDIOBOOK_SCAN_STOP_REASONS.folder_unresponsive,
  io_error: AUDIOBOOK_SCAN_STOP_REASONS.folder_io_error,
  unknown: AUDIOBOOK_SCAN_STOP_REASONS.folder_not_checked,
};

/** The reason a root folder is skipped for, or null when it can be scanned. */
export function audiobookScanStopReason(state: RootFolderState): AudiobookScanStopReason | null {
  // eslint-disable-next-line security/detect-object-injection -- fixed state record keyed by a narrowed RootFolderState, never input
  return state === 'writable' || state === 'read_only' ? null : STOP_BY_STATE[state];
}

export interface AudiobookScanJobDeps {
  store: Pick<AudiobookScanStore, 'scanRootFolder'>;
  settings: Pick<AudiobookSettingsStore, 'get'>;
  rootFolders: Pick<RootFolderStore, 'list'>;
  monitor: Pick<RootFolderMonitor, 'check'>;
  logger: Pick<Logger, 'info' | 'warn'>;
  /** The metadata read step (#405): folds what the files and sidecars say into each book. */
  reader: AudiobookReader;
}

/**
 * Groups every audiobook root folder, one after another, and reads each
 * folder's books' metadata: the queue runs a single one at a time (a
 * second run would race the first's rows), and one folder's failure ends
 * the run — the next trigger starts it over, and the writes are per
 * folder, so what already ran stays.
 */
export async function runAudiobookScans(
  { store, settings, rootFolders, monitor, logger, reader }: AudiobookScanJobDeps,
  signal: AbortSignal,
): Promise<void> {
  const { subtitleFromFolder } = await settings.get();
  const roots = (await rootFolders.list()).filter(({ moduleId }) => moduleId === 'audiobooks');
  for (const root of roots) {
    if (signal.aborted) return;
    const status = await monitor.check(root.path);
    const reason = audiobookScanStopReason(status.state);
    if (reason !== null) {
      // The books of a folder that cannot be reached stay as they are:
      // flagging them would read a bad mount as a lost library (#404).
      logger.warn({ rootFolderId: root.id, reason }, 'Audiobook scan skipped a root folder');
      continue;
    }
    const summary = await store.scanRootFolder(root.id, { subtitleFromFolder });
    logger.info({ ...summary }, 'Audiobook scan finished');
    const readSummary = await reader.readRootFolder(root.id, root.path, signal);
    logger.info({ ...readSummary }, 'Audiobook metadata read finished');
  }
}