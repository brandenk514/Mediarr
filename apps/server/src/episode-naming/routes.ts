import type { Router } from 'express';
import { EPISODE_NAMING_PREVIEW_REQUEST, EPISODE_NAMING_REQUEST } from '@mediarr/shared';
import { namingRoutes } from '../naming/routes.js';
import type { EpisodeNamingService } from './service.js';

export function episodeNamingRoutes({ service }: { service: EpisodeNamingService }): Router {
  return namingRoutes(service, 'episodeId', {
    format: EPISODE_NAMING_REQUEST,
    preview: EPISODE_NAMING_PREVIEW_REQUEST,
  });
}
