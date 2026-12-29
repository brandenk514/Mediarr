import { createRegradeTrigger, regradeRoutes } from '../regrade/routes.js';
import { bookGrabRoutes } from '../grabs/routes.js';
import { booksImportRoutes, createBooksImportTrigger } from '../books-import/routes.js';
import {
  booksMetadataRefreshRoutes,
  createBooksMetadataRefreshTrigger,
} from '../books-refresh/routes.js';
import { createBookNamingStore } from '../book-naming/store.js';
import { createBookNamingService } from '../book-naming/service.js';
import { bookNamingRoutes } from '../book-naming/routes.js';
import { createBooksManagementStore } from '../books-management/store.js';
import { createBookManagementService } from '../books-management/service.js';
import { bookManagementRoutes } from '../books-management/routes.js';
import { createQualityProfileModule } from '../quality-profiles/module.js';
import { BOOKS_MODULE } from '../quality-profiles/modules.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleGrabs } from './downloads.js';

/** The admin side of the books module; the reads are on its own router. */
export function setupBooks(routes: Routes, deps: AppDeps): void {
  // Books library import (issue #175): a whole-library operation like the
  // TV/movie/music imports — admin-only with the same 202 + job-id trigger
  // shape and fixed dedupe id.
  routes.admin(
    '/books',
    booksImportRoutes({ triggerImport: createBooksImportTrigger(deps.enqueueJob) }),
  );
  // Books metadata refresh (#596): same 202 + job-id trigger shape as the
  // movie refresh (#36), admin-only. OpenLibrary is anonymous, so — unlike
  // the movies mount — there is no provider gate to answer 503 with. The
  // trigger rides the dedicated metadata-refresh queue (#596 review), not
  // the shared one.
  routes.admin(
    '/books',
    booksMetadataRefreshRoutes({
      triggerRefresh: createBooksMetadataRefreshTrigger(deps.enqueueMetadataRefreshJob),
    }),
  );
  // Book quality profiles (issue #205; management was #45): one shared
  // factory serves every module — admin-only, the seeded default ("Any")
  // is protected from deletion; author assignment lives under /books with
  // the other books config (Readarr assigns profiles per author).
  const bookQualityProfiles = createQualityProfileModule(BOOKS_MODULE, {
    db: deps.db,
    // Profile edits, removals and author reassignments sweep the library
    // (#45); same fixed dedupe id as the manual trigger.
    triggerRegrade: createRegradeTrigger('books', deps.enqueueJob),
  });
  routes.admin('/books/quality-profiles', bookQualityProfiles.managementRoutes);
  routes.admin('/books', bookQualityProfiles.assignmentRoutes);
  // Book re-grade (issue #45): re-parses stored edition qualities across
  // the library. Admin-only with the same 202 + job-id trigger shape;
  // profile edits enqueue the same job best-effort (see the
  // quality-profiles service).
  routes.admin(
    '/books',
    regradeRoutes({ triggerRegrade: createRegradeTrigger('books', deps.enqueueJob) }),
  );
  // Book naming (issue #45): settings-level books configuration and its
  // preview — admin-only like the rest of the /books config surface.
  // Preview renders only; actual file renaming executes in M10.
  routes.admin(
    '/books/naming',
    bookNamingRoutes({
      service: createBookNamingService({ store: createBookNamingStore(deps.db) }),
    }),
  );
  // Books-library management (issue #46): the author and book monitored
  // toggles — admin-only like the rest of the /books config surface; the
  // user-scoped reads live on the module router
  // (GET /api/v1/modules/books/library). Books have no manual-identify
  // flow: OpenLibrary matching happens during library import (#175).
  routes.admin(
    '/books',
    bookManagementRoutes({
      service: createBookManagementService({ store: createBooksManagementStore(deps.db) }),
    }),
  );
  // Books grabs (#176): the manual half of the books acquisition chain —
  // the mirror of the music mount (#161): admin-only, and the wanted-book
  // sweep (#176) runs the same parameterized grab service worker-side.
  const grabBooksManagementStore = createBooksManagementStore(deps.db);
  routes.admin(
    '/books/grabs',
    bookGrabRoutes({
      service: createModuleGrabs(
        deps,
        'books',
        async (id) => (await grabBooksManagementStore.getBook(id)) !== null,
      ),
    }),
  );
}
