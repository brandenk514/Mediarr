import { Router } from 'express';
import { eq } from 'drizzle-orm';
import {
  DEFAULT_PLAYBACK_SETTINGS,
  PLAYBACK_SETTINGS,
  type PlaybackSettings,
} from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/** The admin's limits on converting (issue #609), in the generic settings table. */
export const PLAYBACK_SETTINGS_KEY = 'playback.conversion';

export interface PlaybackSettingsStore {
  get(): Promise<PlaybackSettings>;
  set(settings: PlaybackSettings): Promise<void>;
}

export function createPlaybackSettingsStore(db: MediarrDb): PlaybackSettingsStore {
  return {
    async get() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, PLAYBACK_SETTINGS_KEY))
        .limit(1);
      return PLAYBACK_SETTINGS.safeParse(row?.value).data ?? DEFAULT_PLAYBACK_SETTINGS;
    },
    async set(value) {
      await db
        .insert(schema.settings)
        .values({ key: PLAYBACK_SETTINGS_KEY, value })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value, updatedAt: new Date() },
        });
    },
  };
}

/** For admins. What changes counts from the next video on. */
export function playbackSettingsRoutes(store: PlaybackSettingsStore): Router {
  const router = Router();
  router.get('/', async (_req, res, next) => {
    try {
      res.json(await store.get());
    } catch (error) {
      next(error);
    }
  });
  router.put('/', async (req, res, next) => {
    try {
      const parsed = PLAYBACK_SETTINGS.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await store.set(parsed.data);
      res.json(parsed.data);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
