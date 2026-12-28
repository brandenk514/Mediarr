import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { clearModuleFileState } from './prune-cleanup.js';

/**
 * The SQL behind the #277 prune cleanup: a driver that records each query
 * and answers with no rows (same pattern as grabs/store.test.ts).
 */
function recordingDb() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

/**
 * The file state each table clears (#277, with #638's added_at): tracks
 * carry no date of their own — the album does — and the album's files live
 * on the tracks.
 */
const FILE_TABLES = [
  { table: 'movies', nulls: 3, clearsDate: true },
  { table: 'tv_episodes', nulls: 3, clearsDate: true },
  { table: 'music_tracks', nulls: 2, clearsDate: false },
  { table: 'book_editions', nulls: 3, clearsDate: true },
] as const;

describe('clearModuleFileState (#277)', () => {
  it('clears the file state on every file-bearing module table', async () => {
    const { db, queries } = recordingDb();
    await clearModuleFileState(db, ['item-1', 'item-2']);

    expect(queries).toHaveLength(5);
    FILE_TABLES.forEach(({ table, nulls, clearsDate }, index) => {
      // eslint-disable-next-line security/detect-object-injection -- index comes from the fixed FILE_TABLES iteration above
      const query = queries[index];
      expect(query?.sql).toContain(`update "${table}"`);
      expect(query?.sql).toContain('"file_path" = $');
      expect(query?.sql).toContain('"quality" = $');
      expect(query?.sql).toContain('"media_item_id" in (');
      // Tracks carry no date of their own — the album does (#638).
      if (clearsDate) expect(query?.sql).toContain('"added_at" = $');
      // A row an import linked (#639) is not the prune's to clear: the
      // file's path, grade and date belong to the library file, so the
      // guard keeps them while the media-server link goes.
      expect(query?.sql).toContain('"library_file_id" is null');
      // drizzle parameterizes the nulls too: the set values come first,
      // then the doomed item ids.
      expect(query?.params).toEqual([...Array<null>(nulls).fill(null), 'item-1', 'item-2']);
    });
  });

  it('clears added_at + quality on music_albums (its files live on the tracks)', async () => {
    const { db, queries } = recordingDb();
    await clearModuleFileState(db, ['item-1']);

    const albumQuery = queries[4];
    expect(albumQuery?.sql).toContain('update "music_albums"');
    expect(albumQuery?.sql).toContain('"added_at" = $');
    expect(albumQuery?.sql).toContain('"quality" = $');
    expect(albumQuery?.sql).not.toContain('"file_path"');
    // Albums carry no library_file_id of their own — there is nothing to
    // guard (#639); the tracks' guard above keeps their files.
    expect(albumQuery?.sql).not.toContain('"library_file_id"');
    expect(albumQuery?.params).toEqual([null, null, 'item-1']);
  });

  it('never touches music_artists (no file-state columns)', async () => {
    const { db, queries } = recordingDb();
    await clearModuleFileState(db, ['item-1']);
    expect(queries.every((query) => !query.sql.includes('"music_artists"'))).toBe(true);
  });

  it('chunks past the Postgres parameter limit', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => `item-${index}`);
    const { db, queries } = recordingDb();
    await clearModuleFileState(db, ids);

    expect(queries).toHaveLength(10); // two batches × five tables
    // Batch 1: the set-nulls, then the 500 ids; batch 2 carries the rest.
    expect(queries[0]?.params.slice(3)).toHaveLength(500);
    expect(queries[5]?.params.slice(3)).toEqual(['item-500']);
  });

  it('is a no-op without items', async () => {
    const { db, queries } = recordingDb();
    await clearModuleFileState(db, []);
    expect(queries).toHaveLength(0);
  });
});