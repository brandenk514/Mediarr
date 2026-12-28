import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createLibraryStore } from './store.js';

/**
 * The query sequence deleteItems must follow (#277): the doomed item ids
 * are captured BEFORE the delete (the FK nulls the module rows' links the
 * moment the items go away, so a clear afterwards could no longer find
 * them), then the file-state clears, then the delete itself.
 */
function seededDb(selectRows: Record<string, Array<{ id: string }>>) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      for (const [table, rows] of Object.entries(selectRows)) {
        if (sql.startsWith('select') && sql.includes(`"${table}"`)) {
          // pg-proxy maps rows positionally (mapResultRow reads
          // row[columnIndex]), so seeded rows must be value arrays in the
          // selected column's order.
          return { rows: rows.map((row) => [row.id]) };
        }
      }
      return { rows: [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const CLEAR_TABLES = ['movies', 'tv_episodes', 'music_tracks', 'book_editions', 'music_albums'];
/** The tables with an added_at of their own (#638): tracks have none. */
const DATED_TABLES = ['movies', 'tv_episodes', 'book_editions', 'music_albums'];

function updatedTables(queries: Array<{ sql: string }>): Array<string | undefined> {
  return queries.map((query) => /update "([a-z_]+)"/.exec(query.sql)?.[1]);
}

describe('createLibraryStore — #277 prune cleanup', () => {
  it('deleteItems captures the doomed ids, clears file state, then deletes', async () => {
    const { db, queries } = seededDb({ media_items: [{ id: 'item-1' }, { id: 'item-2' }] });
    const deleted = await createLibraryStore(db).deleteItems('lib-1', ['ext-1', 'ext-2']);

    expect(queries).toHaveLength(7);
    // The select scoped to the library and the batch's external ids runs first.
    expect(queries[0]?.sql).toContain('select');
    expect(queries[0]?.sql).toContain('"media_items"');
    expect(queries[0]?.params).toEqual(['lib-1', 'ext-1', 'ext-2']);
    // The five file-state clears follow, targeting exactly the captured ids.
    const updates = queries.slice(1, 6);
    expect(updatedTables(updates)).toEqual(CLEAR_TABLES);
    // drizzle parameterizes the nulls: set values first, then the ids.
    // movies, tv_episodes and book_editions clear file_path + added_at +
    // quality (#638); tracks carry no date of their own — the album does —
    // so they clear file_path + quality; the album clears added_at +
    // quality.
    expect(updates.slice(0, 4).map((query) => query.params)).toEqual([
      [null, null, null, 'item-1', 'item-2'],
      [null, null, null, 'item-1', 'item-2'],
      [null, null, 'item-1', 'item-2'],
      [null, null, null, 'item-1', 'item-2'],
    ]);
    expect(updates[4]?.params).toEqual([null, null, 'item-1', 'item-2']);
    // The delete comes last.
    expect(queries[6]?.sql).toContain('delete from "media_items"');
    expect(deleted).toBe(0); // the driver answered the delete with no rows
  });

  it('deleteItems without external ids touches nothing', async () => {
    const { db, queries } = seededDb({ media_items: [{ id: 'item-1' }] });
    const deleted = await createLibraryStore(db).deleteItems('lib-1', []);

    expect(queries).toHaveLength(0);
    expect(deleted).toBe(0);
  });

  it('deleteLibrary clears only the add dates: linked module rows stay owned', async () => {
    const { db, queries } = seededDb({ media_items: [{ id: 'item-9' }] });
    const removed = await createLibraryStore(db).deleteLibrary('lib-1');

    // No file-state clear: a vanished section does not mean the files are
    // gone, and clearing would make the wanted sweeps re-download them.
    // Their add date came with the link, so it goes with it (#638) — before
    // the delete, whose cascade nulls the links that find the rows.
    expect(queries).toHaveLength(5);
    const clears = queries.slice(0, 4);
    expect(updatedTables(clears)).toEqual(DATED_TABLES);
    for (const clear of clears) {
      expect(clear.sql).toContain('set "added_at" = $1 where');
      expect(clear.sql).toContain('"media_items"."media_library_id" = $2');
      expect(clear.params).toEqual([null, 'lib-1']);
    }
    expect(queries[4]?.sql).toContain('delete from "media_libraries"');
    expect(queries[4]?.params).toEqual(['lib-1']);
    expect(removed).toBe(false); // the driver answered the delete with no rows
  });
});
