import { JOB_NAMES } from '@mediarr/queue';
import { createTvImportStore } from '@mediarr/module-tv';
import { createMovieImportStore } from '@mediarr/module-movies';
import { createMusicImportStore } from '@mediarr/module-music';
import { createBooksImportStore } from '@mediarr/module-books';
import { LIBRARY_SCAN_JOB_OPTS } from '../libraries/post-import.js';
import { createLibraryScanStore } from '../library-scan/store.js';
import { createDownloadClientStore } from '../download-clients/store.js';
import { createDownloadClientService } from '../download-clients/service.js';
import { createDownloadDefaultsStore } from '../download-clients/settings.js';
import { createDownloadGrabLookup } from '../download-clients/downloads.js';
import { downloadClientRoutes } from '../download-clients/routes.js';
import { createDownloadImportStore } from '../download-import/store.js';
import { createDownloadImportSettingsStore } from '../download-import/settings.js';
import { createDownloadImportTrigger, downloadImportRoutes } from '../download-import/routes.js';
import { retryDownloadImport } from '../download-import/pipeline.js';
import { createFsOps } from '../download-import/fsops.js';
import { createDownloadGrabStore } from '../grabs/store.js';
import { createGrabService, type GrabModule, type GrabService } from '../grabs/service.js';
import { createMagnetResolver } from '../indexers/resolver.js';
import { createIndexerStore } from '../indexers/store.js';
import { createIndexerSolverSettingsStore } from '../indexers/solver.js';
import { createBookNamingStore } from '../book-naming/store.js';
import { createMusicNamingStore } from '../music-naming/store.js';
import { createMovieNamingStore } from '../movie-naming/store.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createEpisodeNamingStore } from '../episode-naming/store.js';
import type { AppDeps, Routes } from './context.js';

function createDownloadClients(deps: AppDeps) {
  const defaultsStore = createDownloadDefaultsStore(deps.db);
  const clientService = createDownloadClientService({
    store: createDownloadClientStore(deps.db),
    credentialKey: deps.config.credentialKey,
    defaultsStore,
  });
  return { clientService, defaultsStore };
}

/**
 * A module's grab service: pushes a release from its search into a download
 * client. The wanted sweeps run the same service worker-side.
 */
export function createModuleGrabs(
  deps: AppDeps,
  moduleId: GrabModule,
  scopeExists: (id: string) => Promise<boolean>,
): GrabService {
  return createGrabService({
    moduleId,
    ...createDownloadClients(deps),
    grabStore: createDownloadGrabStore(deps.db),
    rootFolderStore: createRootFolderStore(deps.db),
    scopeExists,
    // Detail-page resolution (#252): the API-side grabs resolve through
    // the same gate and solver route as the worker's. The resolver reads
    // the enabled rows and the solver setting per call, so an edit to
    // either takes effect on the next grab.
    detailResolver: createMagnetResolver({
      store: createIndexerStore(deps.db),
      solverSettings: createIndexerSolverSettingsStore(deps.db),
    }),
  });
}

/** Download clients, and the import of what they finish. */
export function setupDownloads(routes: Routes, deps: AppDeps): void {
  // Download-client management (issue #30): torrent clients the modules
  // grab through — admin-only infrastructure configuration like media
  // servers and indexers. Torrents are addressed by info hash under their
  // client; the settings UI (#33) and import pipeline (#32) build on this.
  routes.admin(
    '/download-clients',
    downloadClientRoutes({
      service: createDownloadClients(deps).clientService,
      grabLookup: createDownloadGrabLookup(deps.db),
    }),
  );
  // Download→library import pipeline (issue #32): the report surface and
  // settings for the job that places completed torrents' files into module
  // root folders. Admin-only global infrastructure like the download
  // clients; the settings UI (#33) builds on the same surface.
  const downloadImportStore = createDownloadImportStore(deps.db);
  const downloadImportSettings = createDownloadImportSettingsStore(deps.db);
  routes.admin(
    '/download-imports',
    downloadImportRoutes({
      store: downloadImportStore,
      settings: downloadImportSettings,
      triggerSweep: createDownloadImportTrigger(deps.enqueueJob),
      logger: deps.logger,
      // Manual retry (#281): re-runs one failed torrent's import on demand.
      // The admin API builds its own pipeline deps.
      retryImport: (row) =>
        retryDownloadImport(
          {
            clientService: createDownloadClients(deps).clientService,
            importStore: downloadImportStore,
            settingsStore: downloadImportSettings,
            rootFolderStore: createRootFolderStore(deps.db),
            rootFolderMonitor: deps.rootFolderMonitor,
            namingFormats: {
              tv: () => createEpisodeNamingStore(deps.db).getFormat(),
              movies: () => createMovieNamingStore(deps.db).getFormat(),
              music: () => createMusicNamingStore(deps.db).getFormat(),
              books: () => createBookNamingStore(deps.db).getFormat(),
            },
            fsOps: createFsOps(),
            // Ephemeral like every scheduled job (#289): finished post-retry
            // syncs must not pile up in Redis.
            enqueueModuleSync: async () =>
              deps.enqueueJob(JOB_NAMES.moduleSync, {}, {
                removeOnComplete: true,
                removeOnFail: true,
              }),
            // Post-import catch-up (#294): the worker asks the media servers
            // to scan, so an unreachable one cannot hold up this request.
            enqueueLibraryScan: (moduleIds) =>
              deps.enqueueJob(JOB_NAMES.libraryScan, { moduleIds }, LIBRARY_SCAN_JOB_OPTS),
            grabStore: createDownloadGrabStore(deps.db),
            importLock: deps.importLock,
            // #639: the same link wiring as the worker's deps — a retried
            // torrent records and links its placed files like a swept one.
            linkStores: {
              tv: createTvImportStore(deps.db),
              movies: createMovieImportStore(deps.db),
              music: createMusicImportStore(deps.db),
              books: createBooksImportStore(deps.db),
            },
            libraryFiles: createLibraryScanStore(deps.db),
            scanFolder: (rootFolderId, folder) =>
              deps.libraryScanTrigger.scanFolder(rootFolderId, folder),
            // #647: the retried torrent's placement is the import's own
            // write — the watcher must not scan the folder a second time.
            noteOwnWrite: (path) => deps.libraryWatcher.noteWrite(path),
          },
          row,
          deps.logger,
        ),
    }),
  );
}
