import { and, eq, sql } from 'drizzle-orm';
import { PLAYBACK_PREFERENCES, type PlaybackPreferences } from '@mediarr/shared';
import { schema, type MediarrDb } from '@mediarr/db';

/** What a user wants to hear and read (issue #611), one row for each user. */
const KEY = 'playback.languages';
const { userPreferences } = schema;

export interface PlaybackPreferencesStore {
  get(userId: string): Promise<PlaybackPreferences>;
  /** Leaves what is not in `changes` as it was. */
  update(userId: string, changes: PlaybackPreferences): Promise<void>;
}

export function createPlaybackPreferencesStore(db: MediarrDb): PlaybackPreferencesStore {
  return {
    async get(userId) {
      const [row] = await db
        .select({ value: userPreferences.value })
        .from(userPreferences)
        .where(and(eq(userPreferences.userId, userId), eq(userPreferences.key, KEY)));
      return PLAYBACK_PREFERENCES.safeParse(row?.value).data ?? {};
    },
    async update(userId, changes) {
      await db
        .insert(userPreferences)
        .values({ userId, key: KEY, value: changes })
        .onConflictDoUpdate({
          target: [userPreferences.userId, userPreferences.key],
          set: { value: sql`${userPreferences.value} || excluded.value`, updatedAt: new Date() },
        });
    },
  };
}
