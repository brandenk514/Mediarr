import { Router } from 'express';
import { BOOK_MONITORED_REQUEST } from '@mediarr/shared';
import { putItem } from '../management/routes.js';
import type { BookManagementService } from './service.js';

/**
 * Books-library management (issue #46): the author and book monitored
 * toggles. Mounted behind requireAuth + requireAdmin in app.ts under
 * /api/v1/books, next to the other books config routes; the user-scoped
 * reads live on the module router (GET /api/v1/modules/books/library).
 * Books have no manual-identify flow — OpenLibrary matching happens during
 * library import (#175) — so the toggle is the whole surface.
 */
export function bookManagementRoutes({ service }: { service: BookManagementService }): Router {
  const router = Router();
  putItem(router, '/authors/:authorId/monitored', BOOK_MONITORED_REQUEST, (id, { monitored }) =>
    service.setAuthorMonitored(id, monitored),
  );
  putItem(router, '/books/:bookId/monitored', BOOK_MONITORED_REQUEST, (id, { monitored }) =>
    service.setBookMonitored(id, monitored),
  );
  return router;
}
