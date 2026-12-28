import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMusicImportStore } from './store.js';

/** A driver that records each query and answers them with `answers` in turn. */
function fakeDb(answers: unknown[][][] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: answers[queries.length - 1] ?? [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const ADDED = new Date('2026-12-20T10:00:00.000Z');

describe('music import store — linkAlbumMediaItem (#638)', () => {
  it('writes the link and its add date on an unlinked album', async () => {
    const { db, queries } = fakeDb([[['album-1']]]);
    expect(await createMusicImportStore(db).linkAlbumMediaItem('album-1', 'item-1', ADDED)).toBe(
      true,
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('"media_item_id" is null');
    expect(queries[0]?.params).toEqual(['item-1', ADDED.toISOString(), 'album-1']);
  });

  it('refreshes the add date of an album already linked to the item', async () => {
    const { db, queries } = fakeDb();
    // Not a new link, so it must not count as one.
    expect(await createMusicImportStore(db).linkAlbumMediaItem('album-1', 'item-1', ADDED)).toBe(
      false,
    );
    expect(queries).toHaveLength(2);
    const refresh = queries[1];
    expect(refresh?.sql).toMatch(/^update "music_albums" set "added_at" = \$1 where/);
    // Only for this item: an album linked to another one keeps its date.
    expect(refresh?.sql).toContain('"music_albums"."media_item_id" = $3');
    expect(refresh?.sql).toContain('"music_albums"."added_at" is distinct from $4');
    expect(refresh?.params).toEqual([
      ADDED.toISOString(),
      'album-1',
      'item-1',
      ADDED.toISOString(),
    ]);
  });
});
