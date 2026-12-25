import { createRegradeTrigger, regradeRoutes } from '../regrade/routes.js';
import { tvGrabRoutes } from '../grabs/routes.js';
import { createTvImportTrigger, tvImportRoutes } from '../tv-import/routes.js';
import { createTvMetadataRefreshTrigger, tvMetadataRefreshRoutes } from '../tv-refresh/routes.js';
import { createQualityProfileModule } from '../quality-profiles/module.js';
import { TV_MODULE } from '../quality-profiles/modules.js';
import { createTvSeriesAdminStore } from '../tv-series/store.js';
import { createTvSeriesService } from '../tv-series/service.js';
import { tvSeriesRoutes } from '../tv-series/routes.js';
import { createEpisodeNamingStore } from '../episode-naming/store.js';
import { createEpisodeNamingService } from '../episode-naming/service.js';
import { episodeNamingRoutes } from '../episode-naming/routes.js';
import { createFilenameAttributionStore } from '../filename-attribution/store.js';
import { filenameAttributionRoutes } from '../filename-attribution/routes.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleGrabs } from './downloads.js';

/** The admin side of the TV module; the reads are on its own router. */
export function setupTv(routes: Routes, deps: AppDeps): void {
  // TV library import (issue #88): a whole-library operation like sync, so
  // admin-only with the same 202 + job-id trigger shape. The fixed dedupe
  // id caps repeat triggers at the running job plus one follow-up (#289),
  // so the trigger cannot amplify work.
  routes.admin(
    '/tv',
    tvImportRoutes({ triggerImport: createTvImportTrigger(deps.enqueueJob) }),
  );
  // TV metadata refresh (issue #103): a whole-library metadata operation like
  // import, so admin-only with the same 202 + job-id trigger shape. Without
  // a TMDB API key the endpoint answers 503 instead of queueing a no-op.
  routes.admin(
    '/tv',
    tvMetadataRefreshRoutes({
      triggerRefresh: createTvMetadataRefreshTrigger(deps.enqueueJob),
      providerConfigured: Boolean(deps.config.tmdbApiKey),
    }),
  );
  // TV re-grade (issue #110): re-parses stored episode qualities across the
  // library. Admin-only with the same 202 + job-id trigger shape; profile
  // edits enqueue the same job best-effort (see quality-profiles service).
  routes.admin(
    '/tv',
    regradeRoutes({ triggerRegrade: createRegradeTrigger('tv', deps.enqueueJob) }),
  );
  // Quality profiles (issue #205; TV management was #109): one shared
  // factory serves every module — admin-only infrastructure configuration,
  // like root folders. The seeded default ("Any") is protected from
  // deletion; series assignment lives under /tv with the other TV config.
  const tvQualityProfiles = createQualityProfileModule(TV_MODULE, {
    db: deps.db,
    // Profile edits, removals and series reassignments sweep the library
    // (issue #110); same fixed dedupe id as the manual trigger.
    triggerRegrade: createRegradeTrigger('tv', deps.enqueueJob),
  });
  routes.admin('/tv/quality-profiles', tvQualityProfiles.managementRoutes);
  routes.admin('/tv', tvQualityProfiles.assignmentRoutes);
  // Series-library management (issue #123): the monitored toggle and the
  // manual identify flow — admin-only like the rest of the /tv config
  // surface; the user-scoped reads live on the module router
  // (GET /api/v1/modules/tv/series). Identify reuses #107's conflict-checked
  // adoption; a newly identified series' episode data arrives on the next
  // metadata refresh — no automatic job fires here.
  routes.admin(
    '/tv',
    tvSeriesRoutes({
      service: createTvSeriesService({ store: createTvSeriesAdminStore(deps.db) }),
    }),
  );
  // TV grabs (#29): the manual half of the acquisition chain — push a
  // release from the series' release search into a download client, and
  // read the series' grab history. Admin-only like the rest of the /tv
  // mutation surface; the wanted-episode sweep (#29) runs the same grab
  // service worker-side, with the sweep's episode scope attached.
  const grabTvSeriesStore = createTvSeriesAdminStore(deps.db);
  routes.admin(
    '/tv/grabs',
    tvGrabRoutes({
      service: createModuleGrabs(
        deps,
        'tv',
        async (id) => (await grabTvSeriesStore.getSeries(id)) !== null,
      ),
    }),
  );
  // Episode naming (issue #111): settings-level TV configuration and its
  // preview — admin-only like the rest of the /tv config surface. Preview
  // renders only; actual file renaming executes in M10.
  routes.admin(
    '/tv/naming',
    episodeNamingRoutes({
      service: createEpisodeNamingService({ store: createEpisodeNamingStore(deps.db) }),
    }),
  );
  // Filename→series attribution opt-in (issue #98): import-time setting,
  // admin-only like the rest of the /tv config surface. The import worker
  // reads it when the job fires — changes apply to the next import.
  routes.admin(
    '/tv/filename-attribution',
    filenameAttributionRoutes({ store: createFilenameAttributionStore(deps.db) }),
  );
}
