import type { Logger } from '../lib/logger.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import type { RootFolderStore } from '../root-folders/store.js';

/** How often the background job looks at every root folder again (#604). */
export const ROOT_FOLDER_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export interface RootFolderCheckSummary {
  checked: number;
  /** Folders whose files can be neither read nor written to. */
  unreachable: number;
  /** Folders left out because others that do not answer held every thread. */
  notChecked: number;
}

/**
 * Checks all root folders at once, so the whole job ends within one time
 * limit. A folder is logged when its state changes, by id: paths stay out of
 * the log.
 */
export async function runRootFolderCheck(
  store: Pick<RootFolderStore, 'list'>,
  monitor: RootFolderMonitor,
  logger: Pick<Logger, 'info' | 'warn'>,
): Promise<RootFolderCheckSummary> {
  const folders = await store.list();
  monitor.keepOnly(new Set(folders.map(({ path }) => path)));
  const summary: RootFolderCheckSummary = { checked: 0, unreachable: 0, notChecked: 0 };
  await Promise.all(
    folders.map(async ({ id, path }) => {
      const before = monitor.status(path).state;
      const { state } = await monitor.check(path);
      if (state === 'unknown') {
        summary.notChecked += 1;
        return;
      }
      summary.checked += 1;
      const reachable = state === 'writable' || state === 'read_only';
      if (!reachable) {
        summary.unreachable += 1;
      }
      if (state !== before) {
        const details = { rootFolderId: id, state };
        if (reachable) {
          logger.info(details, 'Root folder can be reached');
        } else {
          logger.warn(details, 'Root folder cannot be reached');
        }
      }
    }),
  );
  return summary;
}
