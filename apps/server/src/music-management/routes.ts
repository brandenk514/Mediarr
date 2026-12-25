import { Router } from 'express';
import { MUSIC_MONITORED_REQUEST } from '@mediarr/shared';
import { putItem } from '../management/routes.js';
import type { MusicManagementService } from './service.js';

/**
 * Music-library management (issue #42): the artist and album monitored
 * toggles. Mounted behind requireAuth + requireAdmin in app.ts under
 * /api/v1/music, next to the other music config routes; the user-scoped
 * reads live on the module router (GET /api/v1/modules/music/library).
 * Music has no manual-identify flow — MBID matching happens during
 * library import (#160) — so the toggle is the whole surface.
 */
export function musicManagementRoutes({ service }: { service: MusicManagementService }): Router {
  const router = Router();
  putItem(router, '/artists/:artistId/monitored', MUSIC_MONITORED_REQUEST, (id, { monitored }) =>
    service.setArtistMonitored(id, monitored),
  );
  putItem(router, '/albums/:albumId/monitored', MUSIC_MONITORED_REQUEST, (id, { monitored }) =>
    service.setAlbumMonitored(id, monitored),
  );
  return router;
}
