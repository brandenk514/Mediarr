import { Router } from 'express';
import { MOVIE_SETTINGS_REQUEST } from '@mediarr/shared';
import type { MovieSettingsStore } from './store.js';

/**
 * The movie-module settings API (#519): the country whose TMDB release
 * dates the metadata refresh stores. Mounted admin-only under /api/v1/movies
 * behind requireAuth + requireAdmin, next to the other movie config routes;
 * #522 reuses the key when it adds the Settings-area controls.
 */
export function movieSettingsRoutes({ store }: { store: MovieSettingsStore }): Router {
  const router = Router();

  router.get('/settings', async (_req, res, next) => {
    try {
      res.json(await store.getSettings());
    } catch (error) {
      next(error);
    }
  });

  router.put('/settings', async (req, res, next) => {
    try {
      const parsed = MOVIE_SETTINGS_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      // A partial update: an omitted field keeps its stored value, so an
      // empty body just answers the current settings.
      const { releaseDateCountry } = parsed.data;
      if (releaseDateCountry !== undefined) {
        await store.setReleaseDateCountry(releaseDateCountry);
      }
      res.json(
        releaseDateCountry === undefined
          ? await store.getSettings()
          : { releaseDateCountry },
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}