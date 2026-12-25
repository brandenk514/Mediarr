import type { Router } from 'express';
import { MUSIC_NAMING_PREVIEW_REQUEST, MUSIC_NAMING_REQUEST } from '@mediarr/shared';
import { namingRoutes } from '../naming/routes.js';
import type { MusicNamingService } from './service.js';

export function musicNamingRoutes({ service }: { service: MusicNamingService }): Router {
  return namingRoutes(service, 'trackId', {
    format: MUSIC_NAMING_REQUEST,
    preview: MUSIC_NAMING_PREVIEW_REQUEST,
  });
}
