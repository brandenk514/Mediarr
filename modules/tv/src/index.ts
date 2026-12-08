import { Router } from 'express';
import type { MediarrModule } from '@mediarr/module-api';

export const tvModule: MediarrModule = {
  descriptor: {
    id: 'tv',
    name: 'TV',
    version: '0.1.0',
    description:
      'Series and episode tracking — the Sonarr-equivalent module. Library data arrives with milestone M3.',
  },
  createRouter(): Router {
    const router = Router();
    router.get('/library', (_req, res) => {
      res.json({ module: 'tv', status: 'not-implemented', milestone: 'M3', library: [] });
    });
    return router;
  },
};