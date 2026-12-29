import { Router } from 'express';
import { SERIES_MONITORED_REQUEST, SERIES_TMDB_ID_REQUEST } from '@mediarr/shared';
import { deleteItem, putItem } from '../management/routes.js';
import type { TvSeriesService } from './service.js';

/**
 * Series-library management (issue #123): the monitored toggle, the
 * manual identify flow and removal (#521). Mounted behind requireAuth + requireAdmin in app.ts,
 * next to the other /tv configuration routes; the user-scoped reads live on
 * the module router (GET /api/v1/modules/tv/series).
 */
export function tvSeriesRoutes({ service }: { service: TvSeriesService }): Router {
  const router = Router();
  putItem(router, '/series/:seriesId/monitored', SERIES_MONITORED_REQUEST, (id, { monitored }) =>
    service.setSeriesMonitored(id, monitored),
  );
  putItem(router, '/series/:seriesId/tmdb-id', SERIES_TMDB_ID_REQUEST, (id, { tmdbId, replace }) =>
    service.identifySeriesTmdbId(id, tmdbId, replace),
  );
  deleteItem(router, '/series/:seriesId', (id) => service.removeSeries(id));
  return router;
}
