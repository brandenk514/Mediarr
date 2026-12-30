import { Router } from 'express';
import { z } from 'zod';
import { DISCOVER_PREFERENCES, DISCOVER_SETTINGS } from '@mediarr/shared';
import { sessionRoute } from '../lib/session-route.js';
import type { DiscoverSettingsStore } from './settings.js';

const NO_INPUT = z.unknown();

/** For admins: what Discover shows to everyone. */
export function discoverSettingsRoutes(store: DiscoverSettingsStore): Router {
  const router = Router();
  router.get('/', sessionRoute(NO_INPUT, 'query', () => store.get()));
  router.put(
    '/',
    sessionRoute(DISCOVER_SETTINGS, 'body', async (settings) => {
      await store.set(settings);
      return settings;
    }),
  );
  return router;
}

/** What the signed-in user chose instead. No route takes a user id. */
export function discoverPreferencesRoutes(store: DiscoverSettingsStore): Router {
  const router = Router();
  const answer = async (userId: string) => {
    const [own, defaults] = await Promise.all([store.preferences(userId), store.get()]);
    return { own, defaults };
  };
  router.get('/', sessionRoute(NO_INPUT, 'query', (_input, { userId }) => answer(userId)));
  router.put(
    '/',
    sessionRoute(DISCOVER_PREFERENCES, 'body', async (preferences, { userId }) => {
      await store.setPreferences(userId, preferences);
      return answer(userId);
    }),
  );
  return router;
}
