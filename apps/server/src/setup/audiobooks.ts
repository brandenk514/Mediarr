import { audiobookCoverRoutes } from '../audiobooks-covers/routes.js';
import { createAudiobookCoverStore } from '../audiobooks-covers/store.js';
import { audiobookMetadataRoutes } from '../audiobooks-metadata/routes.js';
import { audiobookEditRoutes } from '../audiobooks-edit/routes.js';
import { createAudiobookEditStore } from '../audiobooks-edit/store.js';
import { audiobookScanRoutes } from '../audiobooks-scan/routes.js';
import { createAudiobookSettingsStore } from '../audiobooks-scan/settings.js';
import { createAudiobookScanStore } from '../audiobooks-scan/store.js';
import { createArtworkCache } from '../artwork/cache.js';
import { createRootFolderStore } from '../root-folders/store.js';
import type { AppDeps, Routes } from './context.js';

/** The audiobook scan (#404), editing (#408), online metadata (#407) and
 * covers (#410): the trigger that starts the library scans of the audiobook
 * root folders, the single-book rescan, the settings the folder naming and
 * the metadata provider read, the hand corrections to the books and the
 * credits behind them — admins only — the covers a hand sets for the books
 * and the authors (#410, admins only), and the provider lookups under
 * /modules/audiobooks/metadata, any signed-in user, the way the other
 * modules' metadata routes are. The grouping itself runs on its own
 * queue, after the scans complete (#404). */
export function setupAudiobooks(routes: Routes, deps: AppDeps): void {
  // The scan router goes first: it owns PUT /settings, and the edit
  // router's PUT /:bookId would swallow it.
  const scanStore = createAudiobookScanStore(deps.db);
  const settings = createAudiobookSettingsStore(deps.db);
  routes.admin(
    '/audiobooks',
    audiobookScanRoutes({
      rootFolderStore: createRootFolderStore(deps.db),
      libraryScanTrigger: deps.libraryScanTrigger,
      settings,
      store: scanStore,
    }),
  );
  routes.admin(
    '/audiobooks',
    audiobookEditRoutes({
      store: createAudiobookEditStore(deps.db),
      // A corrected play order rescans the book, so its chapters follow
      // the order that plays (#408 review).
      rescan: scanStore,
      libraryScanTrigger: deps.libraryScanTrigger,
    }),
  );
  // The cover routes (#410) mount after the edit router, at the same
  // path: their paths — /covers/:bookId and /authors/:authorId/cover —
  // carry more segments than any of the edit router's /:bookId family
  // (#408's mount-order lesson), so the two never collide. They write
  // through the same artwork cache the artwork job reads (#644), and a
  // cover a hand sets rides the `manual` source the job never replaces.
  routes.admin(
    '/audiobooks',
    audiobookCoverRoutes({
      store: createAudiobookCoverStore(deps.db),
      cache: createArtworkCache(deps.config.artworkDir),
      provider: deps.audiobooksMetadataProvider,
      settings,
      // A removal starts the artwork job, so the automatic cover comes back
      // without waiting the job's six-hour schedule (#826 review).
      startArtwork: deps.startArtwork,
    }),
  );
  // The metadata routes (#407) go under /modules/audiobooks/metadata,
  // mounted ahead of the registry's /modules/:id loop so the exact path
  // wins over a module-id match — the posture #166's visibility route
  // takes — and stay ahead of it when the module registers with #411.
  routes.signedIn(
    '/modules/audiobooks/metadata',
    audiobookMetadataRoutes({
      // The process's one client (#410): the throttle and the cache are
      // the process's, the way the MCP providers' are (#266), and the
      // cover routes and the artwork worker ask through the same one.
      provider: deps.audiobooksMetadataProvider,
      settings,
    }),
  );
}