/** The preferences are kept in Postgres, so this needs one, as in CI. */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@mediarr/db';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createPlaybackPreferencesStore } from './preferences.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)('createPlaybackPreferencesStore', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
  }, 60_000);
  afterAll(() => database?.close());

  it('keeps the audio and the subtitles of each user apart', async () => {
    const { db } = database;
    const store = createPlaybackPreferencesStore(db);
    const [anna, ben] = (
      await db
        .insert(schema.users)
        .values(['anna', 'ben'].map((username) => ({ username, passwordHash: '' })))
        .returning()
    ).map(({ id }) => id);
    const audio = { language: 'ja', audioDescription: false };
    const subtitles = { language: 'en', forced: false, hearingImpaired: true };

    await expect(store.get(anna!)).resolves.toEqual({});
    await store.update(anna!, { audio });
    await store.update(anna!, { subtitles });
    await expect(store.get(anna!)).resolves.toEqual({ audio, subtitles });
    // Off is a choice too.
    await store.update(anna!, { subtitles: null });
    await expect(store.get(anna!)).resolves.toEqual({ audio, subtitles: null });
    await expect(store.get(ben!)).resolves.toEqual({});

    await db.delete(schema.users).where(eq(schema.users.id, anna!));
    await expect(store.get(anna!)).resolves.toEqual({});
  });
});
