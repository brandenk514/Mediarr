import { createRegradeTrigger, regradeRoutes } from '../regrade/routes.js';
import { musicGrabRoutes } from '../grabs/routes.js';
import { createMusicImportTrigger, musicImportRoutes } from '../music-import/routes.js';
import {
  createMusicMetadataRefreshTrigger,
  musicMetadataRefreshRoutes,
} from '../music-refresh/routes.js';
import { createMusicNamingStore } from '../music-naming/store.js';
import { createMusicNamingService } from '../music-naming/service.js';
import { musicNamingRoutes } from '../music-naming/routes.js';
import { createMusicManagementStore } from '../music-management/store.js';
import { createMusicManagementService } from '../music-management/service.js';
import { musicManagementRoutes } from '../music-management/routes.js';
import { createQualityProfileModule } from '../quality-profiles/module.js';
import { MUSIC_MODULE } from '../quality-profiles/modules.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleGrabs } from './downloads.js';

/** The admin side of the music module; the reads are on its own router. */
export function setupMusic(routes: Routes, deps: AppDeps): void {
  // Music library import (issue #160): a whole-library operation like the
  // TV/movie imports — admin-only with the same 202 + job-id trigger shape
  // and fixed dedupe id.
  routes.admin(
    '/music',
    musicImportRoutes({ triggerImport: createMusicImportTrigger(deps.enqueueJob) }),
  );
  // Music metadata refresh (#596): same 202 + job-id trigger shape as the
  // movie refresh (#36), admin-only. MusicBrainz is anonymous, so — unlike
  // the movies mount — there is no provider gate to answer 503 with. The
  // trigger rides the dedicated metadata-refresh queue (#596 review), not
  // the shared one.
  routes.admin(
    '/music',
    musicMetadataRefreshRoutes({
      triggerRefresh: createMusicMetadataRefreshTrigger(deps.enqueueMetadataRefreshJob),
    }),
  );
  // Music quality profiles (issue #205; management was #41): one shared
  // factory serves every module — admin-only, the seeded default ("Any")
  // is protected from deletion; artist assignment lives under /music with
  // the other music config (Lidarr assigns profiles per artist).
  const musicQualityProfiles = createQualityProfileModule(MUSIC_MODULE, {
    db: deps.db,
    // Profile edits, removals and artist reassignments sweep the library
    // (#41); same fixed dedupe id as the manual trigger.
    triggerRegrade: createRegradeTrigger('music', deps.enqueueJob),
  });
  routes.admin('/music/quality-profiles', musicQualityProfiles.managementRoutes);
  routes.admin('/music', musicQualityProfiles.assignmentRoutes);
  // Music-library management (issue #42): the artist and album monitored
  // toggles — admin-only like the rest of the /music config surface; the
  // user-scoped reads live on the module router
  // (GET /api/v1/modules/music/library). Music has no manual-identify
  // flow (contrast movieManagementRoutes): MBID matching happens during
  // library import (#160).
  routes.admin(
    '/music',
    musicManagementRoutes({
      service: createMusicManagementService({ store: createMusicManagementStore(deps.db) }),
    }),
  );
  // Music grabs (#161): the manual half of the music acquisition chain —
  // the mirror of the movie mount (#145): admin-only, and the wanted-album
  // sweep (#161) runs the same parameterized grab service worker-side.
  const grabMusicAlbumStore = createMusicManagementStore(deps.db);
  routes.admin(
    '/music/grabs',
    musicGrabRoutes({
      service: createModuleGrabs(
        deps,
        'music',
        async (id) => (await grabMusicAlbumStore.getAlbum(id)) !== null,
      ),
    }),
  );
  // Music re-grade (issue #41): re-parses stored track qualities across
  // the library. Admin-only with the same 202 + job-id trigger shape;
  // profile edits enqueue the same job best-effort (see the
  // quality-profiles service).
  routes.admin(
    '/music',
    regradeRoutes({ triggerRegrade: createRegradeTrigger('music', deps.enqueueJob) }),
  );
  // Music naming (issue #41): settings-level music configuration and its
  // preview — admin-only like the rest of the /music config surface.
  // Preview renders only; actual file renaming executes in M10.
  routes.admin(
    '/music/naming',
    musicNamingRoutes({
      service: createMusicNamingService({ store: createMusicNamingStore(deps.db) }),
    }),
  );
}
