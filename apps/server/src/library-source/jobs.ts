import type { WantedModule } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { LibrarySourceStore } from './settings.js';
import type { WorkGate } from './work-gate.js';

export interface SourceJobs {
  /** A job for the media server, such as a sync: nothing without one. */
  withMediaServer<Job>(name: string, run: (job: Job) => Promise<void>): (job: Job) => Promise<void>;
  /** An automatic search for missing titles, which the switch pauses. */
  search(module: WantedModule, run: () => Promise<void>): () => Promise<void>;
}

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
  return {
    withMediaServer: (name, run) => (job) =>
      gate.run(async () => {
        if ((await store.get()).source === 'media_server') await run(job);
        else logger.info({ job: name }, 'Skipped: the library comes from the media folders');
      }),

    search: (module, run) => () =>
      gate.run(async () => {
        const { searchesPaused, switchedAt } = await store.get();
        if (searchesPaused) {
          logger.info({ module }, 'Search skipped until an admin has seen what the switch did');
          return;
        }
        // An admin can switch without a folder for some media types. Everything
        // of those is missing, and a download would have nowhere to go.
        if (
          switchedAt !== null &&
          !(await rootFolders.list()).some(({ moduleId }) => moduleId === module)
        ) {
          logger.info({ module }, 'Search skipped: there is no media folder');
          return;
        }
        await run();
      }),
  };
}
