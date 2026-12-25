import type { Router } from 'express';
import { MOVIE_NAMING_PREVIEW_REQUEST, MOVIE_NAMING_REQUEST } from '@mediarr/shared';
import { namingRoutes } from '../naming/routes.js';
import type { MovieNamingService } from './service.js';

export function movieNamingRoutes({ service }: { service: MovieNamingService }): Router {
  return namingRoutes(service, 'movieId', {
    format: MOVIE_NAMING_REQUEST,
    preview: MOVIE_NAMING_PREVIEW_REQUEST,
  });
}
