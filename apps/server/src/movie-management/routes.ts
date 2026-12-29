import { Router } from 'express';
import { MOVIE_MONITORED_REQUEST, MOVIE_TMDB_ID_REQUEST } from '@mediarr/shared';
import { deleteItem, putItem } from '../management/routes.js';
import type { MovieManagementService } from './service.js';

/**
 * Movie-library management (issue #38): the monitored toggle, the manual
 * identify flow and removal (#521). Mounted behind requireAuth + requireAdmin in app.ts under
 * /api/v1/movies, next to the other movie config routes; the user-scoped
 * reads live on the module router (GET /api/v1/modules/movies/library).
 */
export function movieManagementRoutes({ service }: { service: MovieManagementService }): Router {
  const router = Router();
  putItem(router, '/:movieId/monitored', MOVIE_MONITORED_REQUEST, (id, { monitored }) =>
    service.setMovieMonitored(id, monitored),
  );
  putItem(router, '/:movieId/tmdb-id', MOVIE_TMDB_ID_REQUEST, (id, { tmdbId }) =>
    service.identifyMovieTmdbId(id, tmdbId),
  );
  deleteItem(router, '/:movieId', (id) => service.removeMovie(id));
  return router;
}
