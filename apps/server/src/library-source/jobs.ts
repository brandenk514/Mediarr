import type { WantedGetReason, WantedModule } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { LibrarySourceStore } from './settings.js';
import type { WorkGate } from './work-gate.js';

export interface SourceJobs {
  /** A job for the media server, such as a sync: nothing without one. */
  withMediaServer<Job>(name: string, run: (job: Job) => Promise<void>): (job: Job) => Promise<void>;
  /** An automatic search for missing titles, which the switch pauses. */
  search(module: WantedModule, run: () => Promise<void>): () => Promise<void>;
  /** Why such a search would do nothing now; null when it would run. */
  whyNoSearch(module: WantedModule): Promise<NoSearchReason | null>;
}

export type NoSearchReason = Extract<WantedGetReason, 'searches_paused' | 'no_media_folder'>;

/** The jobs that depend on where the library comes from (issue #646), read anew at each run. */
export function createSourceJobs({
  store,
  gate,
  rootFolders,
  logger,
}: {
  store: Pick<LibrarySourceStore, 'get'>;
  gate: Pick<WorkGate, 'run'>;
  rootFolders: Pick<RootFolderStore, 'list'>;
  logger: Pick<Logger, 'info'>;
}): SourceJobs {
  async function whyNoSearch(module: WantedModule): Promise<NoSearchReason | null> {
    const { searchesPaused, switchedAt } = await store.get();
    if (searchesPaused) return 'searches_paused';
    // An admin can switch without a folder for some media types. Everything of
    // those is missing, and a download would have nowhere to go.
    if (switchedAt === null) return null;
    const hasFolder = (await rootFolders.list()).some(({ moduleId }) => moduleId === module);
    return hasFolder ? null : 'no_media_folder';
  }

  return {
    whyNoSearch,

    withMediaServer: (name, run) => (job) =>
      gate.run(async () => {
        if ((await store.get()).source === 'media_server') await run(job);
        else logger.info({ job: name }, 'Skipped: the library comes from the media folders');
      }),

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
