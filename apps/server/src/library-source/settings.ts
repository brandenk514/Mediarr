import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type MediarrDb } from '@mediarr/db';
import { LIBRARY_SOURCE } from '@mediarr/shared';
import type { Transaction } from '../management/remove.js';

/** Where the library comes from (issue #646), one row in the generic settings table. */
export const LIBRARY_SOURCE_KEY = 'library.source';

const STORED = z.object({
  source: LIBRARY_SOURCE,
  /** When an admin switched to the media folders; null for an install that started with them. */
  switchedAt: z.iso.datetime().nullable(),
  /** The automatic searches wait until an admin has seen what the switch did. */
  searchesPaused: z.boolean(),
});
export type StoredLibrarySource = z.infer<typeof STORED>;

export interface LibrarySourceStore {
  get(): Promise<StoredLibrarySource>;
  resumeSearches(): Promise<void>;
}

type Queries = MediarrDb | Transaction;

/**
 * An install without the setting is new, or comes from a version that had none.
 * The second kind has a media server, or titles from one. Those of a server that
 * was removed are only known by their paths, which no scan has found and which
 * are in none of the media folders. A backup of such a version that is restored
 * later is decided in the same way.
 */
async function decide(db: Queries): Promise<StoredLibrarySource> {
  const hasOldPath = ['movies', 'tv_episodes', 'music_tracks', 'book_editions'].map(
    (table) => sql`exists (
      select 1 from ${sql.identifier(table)} t
      where t.file_path is not null and t.library_file_id is null
        and not exists (select 1 from root_folders rf where starts_with(t.file_path, rf.path || '/'))
    )`,
  );
  const [found] = await db.execute<{ has: boolean }>(sql`
    select exists (select 1 from media_servers) or exists (select 1 from media_items)
      or ${sql.join(hasOldPath, sql` or `)} as has`);
  return {
    source: found?.has === true ? 'media_server' : 'folders',
    switchedAt: null,
    searchesPaused: false,
  };
}

export async function readLibrarySource(db: Queries): Promise<StoredLibrarySource> {
  const [row] = await db
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, LIBRARY_SOURCE_KEY));
  const parsed = STORED.safeParse(row?.value);
  return parsed.success ? parsed.data : decide(db);
}

export async function writeLibrarySource(db: Queries, value: StoredLibrarySource): Promise<void> {
  await db
    .insert(schema.settings)
    .values({ key: LIBRARY_SOURCE_KEY, value })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: { value, updatedAt: new Date() },
    });
}

/**
 * At startup: keeps the first decision. Otherwise the first media server that
 * is removed would turn an install into one that never had any.
 */
export async function bootLibrarySource(db: MediarrDb): Promise<StoredLibrarySource> {
  const value = await decide(db);
  await db
    .insert(schema.settings)
    .values({ key: LIBRARY_SOURCE_KEY, value })
    .onConflictDoNothing();
  return readLibrarySource(db);
}

export function createLibrarySourceStore(db: MediarrDb): LibrarySourceStore {
  return {
    get: () => readLibrarySource(db),
    async resumeSearches() {
      await db
        .update(schema.settings)
        .set({
          value: sql`jsonb_set(${schema.settings.value}, '{searchesPaused}', 'false')`,
          updatedAt: new Date(),
        })
        .where(eq(schema.settings.key, LIBRARY_SOURCE_KEY));
    },
  };
}
