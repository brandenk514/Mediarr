import type { Router } from 'express';
import { BOOK_NAMING_PREVIEW_REQUEST, BOOK_NAMING_REQUEST } from '@mediarr/shared';
import { namingRoutes } from '../naming/routes.js';
import type { BookNamingService } from './service.js';

export function bookNamingRoutes({ service }: { service: BookNamingService }): Router {
  return namingRoutes(service, 'editionId', {
    format: BOOK_NAMING_REQUEST,
    preview: BOOK_NAMING_PREVIEW_REQUEST,
  });
}
