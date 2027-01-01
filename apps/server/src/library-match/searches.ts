import type { WantedGetReason, WantedModule } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { LibraryMatchStore } from './settings.js';
import type { WorkGate } from './work-gate.js';

export interface PausableSearches {
  /** An automatic search for missing titles, which waits for the library to be matched. */
  search(module: WantedModule, run: () => Promise<void>): () => Promise<void>;
  /** Why such a search would do nothing now; null when it would run. */
  whyNoSearch(module: WantedModule): Promise<NoSearchReason | null>;
}

export type NoSearchReason = Extract<WantedGetReason, 'searches_paused' | 'no_media_folder'>;

/**
 * Until an older library is matched to the media folders (issue #648), all of
 * it would look missing. Read anew at each run, so nothing needs a restart.
 */
export function createPausableSearches({
  store,
  gate,
  rootFolders,
  logger,
}: {
  store: LibraryMatchStore;
  gate: Pick<WorkGate, 'run'>;
  rootFolders: Pick<RootFolderStore, 'list'>;
  logger: Pick<Logger, 'info'>;
}): PausableSearches {
  async function whyNoSearch(module: WantedModule): Promise<NoSearchReason | null> {
    const { step, matchedAt } = await store.get();
    if (step !== 'done') return 'searches_paused';
    // An admin can match a library without a folder for some media types.
    // Everything of those is missing, and a download would have nowhere to go.
    if (matchedAt === null) return null;
    const hasFolder = (await rootFolders.list()).some(({ moduleId }) => moduleId === module);
    return hasFolder ? null : 'no_media_folder';
  }

  return {
    whyNoSearch,

    search: (module, run) => () =>
      gate.run(async () => {
        const reason = await whyNoSearch(module);
        if (reason !== null) {
          logger.info({ module, reason }, 'Search skipped');
          return;
        }
        await run();
      }),
  };
}
